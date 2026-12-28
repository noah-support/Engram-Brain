-- The first source: receiving items, the queue, and turning what the AI read into memories.
--
-- The web server receives as engram_intake, which can only call senses.receive and its helpers.
-- The background work runs as engram_orchestrator. It reads through functions and writes through functions,
-- and every rule that matters is checked here and not in the code around the AI.

create extension if not exists pg_trgm;

------------------------------------------------------------------------------- tables

-- The text of messages. It lives here and not in file storage, so that it is saved, deleted, backed up and
-- restored together with everything that depends on it. The web server cannot read it.
create table senses.content (
  id uuid not null default uuidv7(),
  text text not null,
  primary key (id)
) partition by range (id);

create table senses.job (
  id uuid primary key default uuidv7(),
  stimulus_id uuid not null unique,
  connection_id uuid not null references senses.connection on delete cascade,
  lane text not null check (lane in ('fast', 'batch', 'history')),
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  attempts int not null default 0
);
create index on senses.job (connection_id, lane, run_after);

-- Who is who in a connected app.
create table senses.outside_person (
  connection_id uuid not null references senses.connection on delete cascade,
  external_ref text not null,
  name text not null,
  is_bot boolean not null default false,
  principal_id uuid references barrier.principal on delete set null,
  seen_at timestamptz not null default now(),
  primary key (connection_id, external_ref)
);
create index on senses.outside_person (principal_id);

alter table senses.connection_space
  add column role_id uuid references barrier.role,
  -- Read again from this moment. Set after linking, after an outage and once a day.
  add column catch_up_from timestamptz,
  add column catch_up_lane text not null default 'history' check (catch_up_lane in ('batch', 'history')),
  add column catch_up_at text;
alter table senses.connection
  add column failures int not null default 0,
  add column retry_at timestamptz,
  add column synced_at timestamptz,
  add column sync_wanted boolean not null default false,
  -- Such as https://example.slack.com. Links to the source start with it.
  add column address text;
alter table brainstem.ai_call add column cached_tokens int not null default 0;

insert into brainstem.setting (key, value, needs_second) values
  ('lanes.batch_minutes', '15', false),
  ('lanes.at_once', '4', false),
  ('keep.history_days', '90', false),
  -- One row for each provider, with the reference to its key. Never the key itself.
  ('ai.provider.anthropic', 'null', true),
  ('ai.provider.openai', 'null', true),
  ('ai.provider.xai', 'null', true),
  ('ai.provider.groq', 'null', true),
  ('ai.provider.own', 'null', true),
  ('ai.provider.other', 'null', true),
  -- Which model does which work.
  ('ai.work.read', '{"provider": "anthropic", "model": "claude-haiku-5-5"}', true),
  ('ai.work.choose', '{"provider": "anthropic", "model": "claude-sonnet-5-6"}', true),
  ('ai.work.judge', '{"provider": "anthropic", "model": "claude-sonnet-5-6"}', true);
delete from brainstem.setting where key in ('ai.main_model', 'ai.small_model');

create or replace function brainstem.ensure_partitions(months_ahead int default 12) returns int
language plpgsql security definer set search_path = '' as $$
declare
  parent regclass;
  m timestamptz;
  part text;
  made int := 0;
begin
  foreach parent in array array['senses.stimulus', 'senses.content', 'hippocampus.percept', 'brainstem.event',
    'barrier.audit_log']::regclass[] loop
    for i in 0..months_ahead loop
      m := ((date_trunc('month', now() at time zone 'utc')) + make_interval(months => i)) at time zone 'utc';
      select format('%I.%I', n.nspname, c.relname || to_char(m at time zone 'utc', '_YYYY_MM'))
        into part from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where c.oid = parent;
      if to_regclass(part) is null then
        execute format('create table %s partition of %s for values from (%L) to (%L)', part, parent,
          brainstem.uuid_floor(m),
          brainstem.uuid_floor(((m at time zone 'utc') + interval '1 month') at time zone 'utc'));
        made := made + 1;
      end if;
    end loop;
  end loop;
  return made;
end $$;
select brainstem.ensure_partitions();

create function brainstem.number_setting(the_key text) returns numeric
language sql stable security definer set search_path = '' as $$
  select (value #>> '{}')::numeric from brainstem.setting where key = the_key
$$;

-- What a removed source leaves behind may be removed as well.
create or replace function brainstem.trace_guard() returns trigger language plpgsql as $$
begin
  if current_setting('app.removal', true) = 'yes' then return coalesce(new, old); end if;
  raise exception '% only accepts new rows', tg_table_name using errcode = 'EG001';
end $$;

------------------------------------------------------------------------------- which regions, which people

-- Decision 0004: the most precise link wins. A private space only counts when it is linked itself (A6, A7):
-- linking the whole app never opens a private channel.
create function senses.regions_for(conn uuid, space_ref text, kind text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  with fits as (
    select b.region_id, array_position(array['space', 'record_type', 'connection'], b.part) as rank
    from senses.region_binding b where b.connection_id = conn and (
      (b.part = 'space' and b.selector = space_ref)
      or (not exists (select from senses.connection_space s
            where s.connection_id = conn and s.external_ref = space_ref and s.is_private)
        and (b.part = 'connection' or (b.part = 'record_type' and b.selector = kind)))))
  select array_agg(region_id) from fits where rank = (select min(rank) from fits)
$$;

create function senses.count_dropped(conn uuid, why text, n int default 1) returns void
language sql security definer set search_path = '' as $$
  insert into senses.dropped values (conn, current_date, why, n)
  on conflict (connection_id, day, reason) do update set amount = senses.dropped.amount + excluded.amount
$$;

------------------------------------------------------------------------------- receiving

-- The fields the server needs to check a signature. Never the key itself.
create function senses.receivers(app_system text) returns table (id uuid, secret_ref text, status text)
language sql stable security definer set search_path = '' as $$
  select id, secret_ref, status from senses.connection where system = app_system and secret_ref is not null
$$;

-- Saves one item with its place in the queue, or nothing at all.
-- The audience and the regions come from here and never from the sender (A4).
create function senses.receive(item jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  conn senses.connection;
  sp senses.connection_space;
  ref text := item ->> 'external_ref';
  v text := item ->> 'version';
  latest text;
  regions uuid[];
  stim uuid := uuidv7();
  body uuid := uuidv7();
  trace uuid := uuidv7();
  happened timestamptz := least((item ->> 'occurred_at')::timestamptz, now());
  old record;
  the_lane text := item ->> 'lane';
  who senses.outside_person;
  every_minutes int;
begin
  select * into conn from senses.connection where id = (item ->> 'connection_id')::uuid;
  if conn.id is null or conn.status not in ('active', 'failing') then return 'off'; end if;
  select * into sp from senses.connection_space where connection_id = conn.id and external_ref = item ->> 'space';
  regions := senses.regions_for(conn.id, item ->> 'space', item ->> 'record_type');
  if regions is null or sp.id is null or sp.audience_id is null then
    perform senses.count_dropped(conn.id, 'not_linked');
    return 'not_linked';
  end if;
  -- The app says it is private and we do not know that yet. Not before the members are known.
  if (item ->> 'is_private')::boolean and not sp.is_private then
    perform senses.want_sync(conn.id);
    perform senses.count_dropped(conn.id, 'access_unknown');
    return 'not_linked';
  end if;

  -- One item at a time, so that versions cannot overtake each other.
  perform pg_advisory_xact_lock(hashtextextended(conn.id || ref, 1));
  select max(source_version collate "C") into latest from senses.stimulus_key
    where connection_id = conn.id and external_ref = ref;
  if latest = v collate "C" then return 'duplicate'; end if;
  if latest > v collate "C" then return 'older'; end if;

  select * into who from senses.outside_person where connection_id = conn.id and external_ref = item ->> 'author';
  insert into senses.stimulus_key values (conn.id, ref, v, stim);
  insert into senses.content values (body, item ->> 'text');
  insert into senses.stimulus (id, principal_id, author_ref, connection_id, space_id, kind, record_type, external_ref,
    source_version, context_ref, url, content_hash, content_ref, audience_id, scope_id, source_rank, origin,
    changed_by_type, trace_id, occurred_at)
  values (stim, conn.principal_id,
    coalesce('person:' || who.principal_id, conn.system || ':' || (item ->> 'author')), conn.id, sp.id, 'raw',
    item ->> 'record_type', ref, v, item ->> 'context_ref', item ->> 'url',
    pg_catalog.sha256(pg_catalog.convert_to(item ->> 'text', 'UTF8')), 'content:' || body, sp.audience_id,
    cortex.scope_for(regions),
    case when who.principal_id is not null and item ->> 'changed_by' = 'person' then item ->> 'rank' else 'unverified' end,
    case when who.principal_id is not null then 'inside' else 'outsider' end, item ->> 'changed_by', trace, happened);

  for old in select id from senses.stimulus where connection_id = conn.id and external_ref = ref and id <> stim
      and status not in ('replaced', 'deleted') loop
    perform senses.forget(old.id, 'replaced');
  end loop;

  every_minutes := brainstem.number_setting('lanes.batch_minutes');
  insert into senses.job (stimulus_id, connection_id, lane, run_after) values (stim, conn.id, the_lane,
    case when the_lane = 'batch' and every_minutes > 0
      then to_timestamp(ceil(extract(epoch from now()) / (every_minutes * 60)) * every_minutes * 60) else now() end);
  -- A new message can make clear what an earlier one in the same thread was about.
  if item ->> 'context_ref' is not null then
    insert into senses.job (stimulus_id, connection_id, lane, run_after)
    select s.id, conn.id, the_lane, now() + make_interval(mins => every_minutes) from senses.stimulus s
    where s.connection_id = conn.id and s.context_ref = item ->> 'context_ref' and s.status = 'processed'
      and s.space_id = sp.id and exists (select from hippocampus.percept p where p.stimulus_id = s.id
        and p.status = 'waiting' and p.waiting_for <> 'level')
    on conflict (stimulus_id) do nothing;
    update senses.stimulus s set status = 'pending' where s.status = 'processed'
      and exists (select from senses.job j where j.stimulus_id = s.id) and s.connection_id = conn.id
      and s.context_ref = item ->> 'context_ref';
  end if;

  if coalesce((item ->> 'secrets')::int, 0) > 0 then
    insert into brainstem.security_event (kind, severity, detail)
      values ('secret_in_message', 'medium', jsonb_build_object('stimulus_id', stim, 'amount', (item ->> 'secrets')::int));
    insert into brainstem.notification (principal_id, kind, subject_id)
      select distinct r.owner_id, 'secret_found', stim from cortex.region r
      where r.id = any (regions) and r.owner_id is not null and r.owner_accepted_at is not null;
  end if;
  update senses.connection set last_read_at = now() where id = conn.id;
  return 'saved';
end $$;

-- An item was deleted in the app. A later copy of an old version is then ignored.
create function senses.receive_removal(conn uuid, ref text) returns text
language plpgsql security definer set search_path = '' as $$
declare s record; n int := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(conn || ref, 1));
  insert into senses.stimulus_key values (conn, ref, '~deleted', uuidv7()) on conflict do nothing;
  for s in select id from senses.stimulus where connection_id = conn and external_ref = ref and status <> 'deleted' loop
    perform senses.forget(s.id, 'deleted');
    n := n + 1;
  end loop;
  return case when n > 0 then 'deleted' else 'unknown' end;
end $$;

-- Takes back everything that came from one item, and deletes its text.
create function senses.forget(stim uuid, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare s senses.stimulus;
begin
  select * into strict s from senses.stimulus where id = stim for update;
  perform hippocampus.withdraw(stim);
  delete from senses.content where id = substr(s.content_ref, 9)::uuid;
  delete from senses.job where stimulus_id = stim;
  update senses.stimulus set status = new_status, processed_at = now() where id = stim;
end $$;

-- The app could not deliver everything. Read the linked spaces again from this moment.
create function senses.catch_up(conn uuid, since timestamptz) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update senses.connection_space s set catch_up_from = least(s.catch_up_from, since), catch_up_lane = 'batch', catch_up_at = null
    where s.connection_id = conn and senses.regions_for(conn, s.external_ref, '') is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- Members or visibility changed in the app.
create function senses.want_sync(conn uuid) returns void
language sql security definer set search_path = '' as $$
  update senses.connection set sync_wanted = true where id = conn and not sync_wanted
$$;

------------------------------------------------------------------------------- keeping up with the app

-- People of the app. Only an address the company directory knows makes someone a colleague.
create function senses.sync_people(conn uuid, people jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int; person_type uuid := (select id from hippocampus.entity_type where name = 'Person');
begin
  insert into senses.outside_person (connection_id, external_ref, name, is_bot, principal_id, seen_at)
  select conn, x ->> 'ref', x ->> 'name', coalesce((x ->> 'is_bot')::boolean, false), p.id, now()
  from jsonb_array_elements(people) x left join barrier.principal p on p.type = 'user'
    and lower(p.email) = lower(x ->> 'email') and not coalesce((x ->> 'is_bot')::boolean, false)
  on conflict (connection_id, external_ref) do update set name = excluded.name, is_bot = excluded.is_bot,
    principal_id = excluded.principal_id, seen_at = now();
  get diagnostics n = row_count;
  -- Colleagues exist as entities from the start. Otherwise nobody would know that there are two people called Jan.
  with missing as (
    select o.external_ref, o.name, uuidv7() as entity from senses.outside_person o
    where o.connection_id = conn and o.principal_id is not null and not exists (
      select from hippocampus.entity_alias a where a.connection_id = conn and a.value = o.external_ref)
  ), made as (
    insert into hippocampus.entity (id, entity_type_id, name) select entity, person_type, name from missing returning id
  )
  insert into hippocampus.entity_alias (entity_id, connection_id, value)
    select m.entity, conn, m.external_ref from missing m join made on made.id = m.entity;
  return n;
end $$;

-- One channel or folder as the app has it now. Members are only needed when it is private.
create function senses.sync_space(conn uuid, ref text, space_name text, private boolean, members text[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s senses.connection_space; aud uuid;
begin
  insert into senses.connection_space (connection_id, name, external_ref, is_private) values (conn, space_name, ref, private)
    on conflict (connection_id, external_ref) do update set name = excluded.name, is_private = excluded.is_private
    returning * into s;
  if private and members is null then return s.id; end if;
  if private and s.role_id is null then
    insert into barrier.role (name, kind) values (s.id::text, 'space') returning id into s.role_id;
  end if;
  if private then
    delete from barrier.principal_role pr where pr.role_id = s.role_id and pr.principal_id not in (
      select o.principal_id from senses.outside_person o
      where o.connection_id = conn and o.external_ref = any (members) and o.principal_id is not null);
    insert into barrier.principal_role select o.principal_id, s.role_id from senses.outside_person o
      where o.connection_id = conn and o.external_ref = any (members) and o.principal_id is not null on conflict do nothing;
    select audience_id into aud from barrier.audience_role where role_id = s.role_id;
    if aud is null then
      insert into barrier.audience (name) values (s.id::text) returning id into aud;
      insert into barrier.audience_role values (aud, s.role_id);
    end if;
  else
    aud := barrier.everyone();
  end if;
  -- Whether it is read is decided in senses.refresh_access, which also starts reading the history.
  update senses.connection_space set role_id = s.role_id, audience_id = aud, access_checked_at = now() where id = s.id;
  return s.id;
end $$;

-- Spaces the app no longer shows us. Nobody may read what only came from there (A11).
create function senses.close_space(the_space uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s senses.connection_space; aud uuid;
begin
  select * into strict s from senses.connection_space where id = the_space for update;
  if s.role_id is null then
    insert into barrier.role (name, kind) values (s.id::text, 'space') returning id into s.role_id;
    insert into barrier.audience (name) values (s.id::text) returning id into aud;
    insert into barrier.audience_role values (aud, s.role_id);
  else
    select audience_id into aud from barrier.audience_role where role_id = s.role_id;
  end if;
  delete from barrier.principal_role where role_id = s.role_id;
  update senses.connection_space set role_id = s.role_id, audience_id = aud, is_private = true where id = s.id;
end $$;

create function senses.close_unchecked() returns int
language plpgsql security definer set search_path = '' as $$
declare s record; n int := 0;
begin
  for s in select id from senses.connection_space x where access_checked_at < now() - interval '2 days'
      and (not is_private or exists (select from barrier.principal_role pr where pr.role_id = x.role_id)) loop
    perform senses.close_space(s.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- After a change in links or access: gives what was read before its new audience and regions, a few hundred at a time.
-- Returns how many are still to do.
create function senses.refresh_access(conn uuid, at_most int default 200) returns int
language plpgsql security definer set search_path = '' as $$
declare s record; left_over int; regions uuid[]; done int := 0;
begin
  -- A space that was just linked is read from the start of the history that the company keeps.
  update senses.connection_space x set status = 'active', catch_up_lane = 'history', catch_up_at = null,
      catch_up_from = now() - make_interval(days => brainstem.number_setting('keep.history_days')::int)
    where x.connection_id = conn and x.status = 'off' and x.audience_id is not null
      and senses.regions_for(conn, x.external_ref, '') is not null;
  update senses.connection_space x set status = 'off', catch_up_from = null
    where x.connection_id = conn and x.status = 'active' and senses.regions_for(conn, x.external_ref, '') is null;
  for s in
    select st.id, st.external_ref, x.audience_id, w.regions, count(*) over () as total
    from senses.stimulus st join senses.connection_space x on x.id = st.space_id
    cross join lateral (select senses.regions_for(conn, x.external_ref, st.record_type) as regions) w
    where st.connection_id = conn and st.status in ('pending', 'processed', 'failed') and (w.regions is null
      or st.audience_id <> x.audience_id
      or (select fingerprint from cortex.region_scope where id = st.scope_id)
        <> (select string_agg(r::text, ',' order by r) from unnest(w.regions) r))
    limit at_most
  loop
    left_over := s.total;
    done := done + 1;
    if s.regions is null then
      -- No longer linked: what came only from here goes. It can be read again after a new link.
      perform senses.forget(s.id, 'deleted');
      delete from senses.stimulus_key where connection_id = conn and external_ref = s.external_ref;
    else
      update senses.stimulus set audience_id = s.audience_id, scope_id = cortex.scope_for(s.regions) where id = s.id;
      perform hippocampus.place_again(s.id);
    end if;
  end loop;
  return coalesce(left_over, 0) - done;
end $$;

------------------------------------------------------------------------------- the queue

-- Every connection has its own limit, so that a flood from one app does not hold up the others.
create function senses.claim(at_most int) returns table (job_id uuid, stimulus_id uuid, connection_id uuid, attempts int)
language plpgsql security definer set search_path = '' as $$
declare c record; free int; quiet boolean; room int := at_most; got int;
begin
  if (select value = 'true' from brainstem.setting where key = 'orchestrator.paused') then return; end if;
  if (select coalesce(sum(cost_usd), 0) from brainstem.ai_call where created_at >= date_trunc('month', now()))
      >= brainstem.number_setting('ai.monthly_limit_usd') then return; end if;
  quiet := not exists (select from senses.job j where j.lane <> 'history' and j.run_after <= now()
    and (j.locked_until is null or j.locked_until < now()));
  for c in select x.id from senses.connection x where x.status in ('active', 'failing') order by random() loop
    exit when room <= 0;
    select brainstem.number_setting('lanes.at_once') - count(*) into free
      from senses.job j where j.connection_id = c.id and j.locked_until > now();
    continue when free <= 0;
    return query
      update senses.job j set locked_until = now() + interval '5 minutes', attempts = j.attempts + 1
      where j.id in (select w.id from senses.job w where w.connection_id = c.id and w.run_after <= now()
          and (w.locked_until is null or w.locked_until < now()) and (quiet or w.lane <> 'history')
        order by array_position(array['fast', 'batch', 'history'], w.lane), w.run_after, w.id
        limit least(free, room) for update skip locked)
      returning j.id, j.stimulus_id, j.connection_id, j.attempts;
    get diagnostics got = row_count;
    room := room - got;
  end loop;
end $$;

-- Tries again later, each time after a longer wait. After eight times the item is marked as failed.
create function senses.job_failed(the_job uuid, problem text, wait boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare j senses.job;
begin
  select * into j from senses.job where id = the_job for update;
  if j.id is null then return; end if;
  if j.attempts >= 8 and not wait then
    update senses.stimulus set status = 'failed', error = left(problem, 80) where id = j.stimulus_id;
    delete from senses.job where id = the_job;
  else
    update senses.job set locked_until = null, attempts = attempts - wait::int,
      run_after = now() + case when wait then interval '1 minute' else make_interval(secs => 15 * 2 ^ j.attempts) end
      where id = the_job;
  end if;
end $$;

create function senses.retry_failed(conn uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not barrier.is_admin('connection_admin', 'system_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  insert into senses.job (stimulus_id, connection_id, lane) select id, conn, 'batch' from senses.stimulus
    where connection_id = conn and status = 'failed' on conflict do nothing;
  update senses.stimulus set status = 'pending', error = null where connection_id = conn and status = 'failed';
  get diagnostics n = row_count;
  perform barrier.audit('retry_failed', 'connection', conn);
  return n;
end $$;

-- Everything the AI steps need for one item. Their answer is checked again when it is saved.
create function senses.item_to_read(stim uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s senses.stimulus; who senses.outside_person; body text;
begin
  select * into s from senses.stimulus where id = stim;
  if s.status is distinct from 'pending' then return null; end if;
  -- Someone can write before the hourly check of people knows them.
  if s.source_rank = 'unverified' and s.changed_by_type = 'person' then
    select o.* into who from senses.outside_person o join senses.connection c on c.id = o.connection_id
      where o.connection_id = s.connection_id and c.system || ':' || o.external_ref = s.author_ref;
    if who.principal_id is not null then
      update senses.stimulus set author_ref = 'person:' || who.principal_id, origin = 'inside',
        source_rank = coalesce((select t.source_rank from hippocampus.trust_rule t
          where t.connection_id = s.connection_id and t.record_type = s.record_type), 'message')
        where id = stim returning * into s;
    end if;
  end if;
  select text into body from senses.content where id = substr(s.content_ref, 9)::uuid;
  return jsonb_build_object('id', s.id, 'connection_id', s.connection_id, 'text', body, 'occurred_at', s.occurred_at,
    'origin', s.origin, 'trace_id', s.trace_id, 'author', senses.author_name(s.connection_id, s.author_ref),
    'is_open', s.audience_id = barrier.everyone(),
    'region_id', (select region_id from cortex.region_scope_region where scope_id = s.scope_id order by region_id limit 1),
    'thread', coalesce((select jsonb_agg(jsonb_build_object('author', t.author, 'text', t.text) order by t.occurred_at) from (
      select senses.author_name(x.connection_id, x.author_ref) as author, k.text, x.occurred_at
      from senses.stimulus x join senses.content k on k.id = substr(x.content_ref, 9)::uuid
      where s.context_ref is not null and x.connection_id = s.connection_id and x.context_ref = s.context_ref
        and x.space_id = s.space_id and x.id <> s.id and x.status in ('pending', 'processed')
      order by abs(extract(epoch from x.occurred_at - s.occurred_at)) limit 30) t), '[]'),
    'people', coalesce((select jsonb_object_agg(o.external_ref, o.name) from senses.outside_person o
      where o.connection_id = s.connection_id and o.external_ref in (
        select m[1] from regexp_matches(body, '<@([A-Z0-9]+)>', 'g') m)), '{}'));
end $$;

create function senses.author_name(conn uuid, ref text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select name from barrier.principal where ref like 'person:%' and id::text = substr(ref, 8)),
    (select o.name from senses.outside_person o join senses.connection c on c.id = o.connection_id
      where o.connection_id = conn and c.system || ':' || o.external_ref = ref))
$$;

------------------------------------------------------------------------------- from reading to memory

create function hippocampus.root(e uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  with recursive up as (select id, merged_into_id from hippocampus.entity where id = e
    union select n.id, n.merged_into_id from hippocampus.entity n join up on n.id = up.merged_into_id)
  select id from up where merged_into_id is null
$$;

-- Everything that was joined into the same thing, itself included.
create function hippocampus.family(e uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  with recursive down as (select hippocampus.root(e) as id
    union select n.id from hippocampus.entity n join down on n.merged_into_id = down.id)
  select id from down
$$;

-- The words the AI may use: types, and the attributes that everyone or this region has.
create function hippocampus.vocabulary(stim uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_agg(jsonb_build_object('type_id', t.id, 'type', t.name, 'definition', t.definition, 'attributes', (
    select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'definition', a.definition, 'kind', a.kind,
      'value_type', a.value_type, 'target', x.name, 'single', a.single_value, 'sensitive', a.is_sensitive) order by a.name, a.id), '[]')
    from hippocampus.attribute a left join hippocampus.entity_type x on x.id = a.target_type_id
    where a.entity_type_id = t.id and a.merged_into_id is null and (a.region_id is null or a.region_id in (
      select r.region_id from cortex.region_scope_region r join senses.stimulus s on s.scope_id = r.scope_id where s.id = stim))
  )) order by t.name)
  from hippocampus.entity_type t where t.status = 'active'
$$;

-- Which existing entities could be meant. An entity this audience does not know yet is only returned when its
-- own name was written, because its name could give something away (A12).
create function hippocampus.find_entities(stim uuid, the_type uuid, called text)
returns table (id uuid, name text, exact boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  s senses.stimulus;
  c record;
  low text := lower(trim(called)) collate "C";
  n int := 0;
  colleague boolean;
begin
  select * into strict s from senses.stimulus x where x.id = stim;
  return query select e.id, e.name, true from hippocampus.entity_alias a join hippocampus.entity e on e.id = a.entity_id
    where a.connection_id = s.connection_id and a.value = trim(called) and e.entity_type_id = the_type;
  if found then return; end if;
  for c in
    with candidates as (
      (select e.id, e.name, lower(e.name) = low as own_name, lower(e.name) = low as same, 1.0 as score from hippocampus.entity e
        -- The name itself, and names that start with it as a whole word: a first name.
        where e.entity_type_id = the_type and lower(e.name) collate "C" >= low and lower(e.name) collate "C" < low || '!' limit 200)
      union all
      (select e.id, e.name, false, true, 1.0 from hippocampus.entity_alias a join hippocampus.entity e on e.id = a.entity_id
        where a.connection_id is null and lower(a.value) = low and e.entity_type_id = the_type limit 50)
      union all
      -- Only the names that look most like it. More would not help the AI to choose.
      (select e.id, e.name, false, false, public.similarity(e.name, called) from hippocampus.entity e
        where e.entity_type_id = the_type and e.name operator(public.%) called
        order by public.similarity(e.name, called) desc limit 40))
    select x.id, x.name, bool_or(x.own_name) as own_name, bool_or(x.same) as same from candidates x
      group by x.id, x.name order by bool_or(x.same) desc, max(x.score) desc, x.name
  loop
    -- Colleagues are known to everyone, by their full name or their first name.
    colleague := exists (select from hippocampus.entity_alias a join senses.outside_person o
      on o.connection_id = a.connection_id and o.external_ref = a.value where a.entity_id = c.id and o.principal_id is not null);
    continue when not (c.own_name or colleague or hippocampus.is_known(c.id, s.audience_id, s.scope_id));
    return query select c.id, c.name, c.same or (colleague and lower(c.name) like replace(replace(low, '%', ''), '_', '') || ' %');
    n := n + 1;
    exit when n >= 12;
  end loop;
end $$;
-- Whether the people who read this item already see a fact about it.
create function hippocampus.is_known(e uuid, aud uuid, scope uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare things uuid[] := array(select hippocampus.family(e));
begin
  return exists (select from hippocampus.memory m where m.entity_id = any (things) and m.scope_id = scope and m.audience_id in (aud, barrier.everyone()))
    or exists (select from hippocampus.memory m where m.value_entity_id = any (things) and m.scope_id = scope and m.audience_id in (aud, barrier.everyone()));
end $$;
create index entity_name_of_type on hippocampus.entity (entity_type_id, (lower(name) collate "C"));
create index on hippocampus.entity using gin (name public.gin_trgm_ops);
create index on hippocampus.entity (merged_into_id) where merged_into_id is not null;

-- W8: two workers that both meet a new client get the same one.
create function hippocampus.entity_for(the_type uuid, called text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare found_id uuid;
begin
  called := left(trim(called), 160);
  if called = '' then raise exception 'An entity needs a name' using errcode = 'EG400'; end if;
  perform pg_advisory_xact_lock(hashtextextended(the_type || lower(called), 2));
  select id into found_id from hippocampus.entity where entity_type_id = the_type and lower(name) = lower(called) limit 1;
  if found_id is null then
    insert into hippocampus.entity (entity_type_id, name) values (the_type, called) returning id into found_id;
  end if;
  return found_id;
end $$;

-- A new kind of detail. It starts as a pointer, so nothing is kept until a person chooses how much Engram keeps.
-- Never for people: what Engram keeps about people is a fixed list that only people extend (A9).
create function hippocampus.propose_attribute(stim uuid, the_type uuid, a jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare found_id uuid; reg uuid; s senses.stimulus;
begin
  select * into strict s from senses.stimulus where id = stim;
  if s.audience_id <> barrier.everyone() or s.origin <> 'inside'
    or (select name from hippocampus.entity_type where id = the_type) = 'Person' then return null; end if;
  select region_id into reg from cortex.region_scope_region where scope_id = s.scope_id order by region_id limit 1;
  insert into hippocampus.attribute (name, definition, kind, entity_type_id, value_type, single_value, region_id)
    values (left(trim(a ->> 'name'), 60), left(a ->> 'definition', 300), 'record', the_type, a ->> 'value_type',
      coalesce((a ->> 'single')::boolean, false), reg)
    on conflict do nothing returning id into found_id;
  if found_id is null then
    select id into found_id from hippocampus.attribute
      where region_id = reg and entity_type_id = the_type and lower(name) = lower(left(trim(a ->> 'name'), 60));
  end if;
  return found_id;
end $$;

-- The memories that answer the same question for the same people.
create function hippocampus.rivals(stim uuid, the_entity uuid, the_attribute uuid)
returns table (id uuid, content text, value text, value_entity_id uuid, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, m.content, m.value, m.value_entity_id, m.valid_from from hippocampus.memory m, senses.stimulus s
  where s.id = stim and m.attribute_id = the_attribute and m.audience_id = s.audience_id and m.scope_id = s.scope_id
    and m.status <> 'retired' and m.entity_id = any (array(select hippocampus.family(the_entity)))
  order by m.changed_at desc limit 40
$$;

-- Code checks that a value fits its attribute. Anything else is refused.
create function hippocampus.value_fits(kind text, value text) returns boolean
language plpgsql stable set search_path = '' as $$
begin
  case kind
  when 'date' then
    if value !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
    perform value::date;
    return true;
  when 'number' then return value ~ '^-?\d{1,15}(\.\d{1,6})?$';
  when 'amount' then return value ~ '^-?\d{1,15}(\.\d{1,2})? (EUR|USD|GBP|CHF|DKK|SEK|NOK|PLN|CZK|HUF|RON|CAD|AUD|JPY)$';
  when 'yes_no' then return value in ('yes', 'no');
  when 'entity' then return value is null;
  else return length(value) between 1 and 500; end case;
exception when datetime_field_overflow or invalid_datetime_format then return false;
end $$;

-- Links one reading to the memory it belongs to, or makes that memory. Needs no AI: the reading holds the judgement.
create function hippocampus.place(the_percept uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  p hippocampus.percept; s senses.stimulus; a hippocampus.attribute; r jsonb;
  e uuid; target uuid; mem uuid; other uuid;
begin
  select * into strict p from hippocampus.percept where id = the_percept;
  select * into strict s from senses.stimulus where id = p.stimulus_id;
  r := p.reading;
  e := (r ->> 'entity_id')::uuid;
  target := (r ->> 'value_entity_id')::uuid;
  select * into strict a from hippocampus.attribute where id = (r ->> 'attribute_id')::uuid;
  perform pg_advisory_xact_lock(hashtextextended(hippocampus.root(e) || a.id::text, 3));
  select m.id into mem from hippocampus.rivals(s.id, e, a.id) m
    where m.id = (r ->> 'same')::uuid
      or (target is not null and hippocampus.root(m.value_entity_id) = hippocampus.root(target))
      or (target is null and lower(trim(m.value)) = lower(trim(r ->> 'value')))
    order by (m.id = (r ->> 'same')::uuid) desc nulls last limit 1;
  if mem is null then
    insert into hippocampus.memory (content, entity_id, attribute_id, value, value_entity_id, audience_id, scope_id,
      region_id, valid_from, warnings, single)
    values (p.content, e, a.id, case when target is null then r ->> 'value' end, target, s.audience_id, s.scope_id,
      case when a.kind = 'practice' then (select region_id from cortex.region_scope_region where scope_id = s.scope_id order by 1 limit 1) end,
      p.observed_at, case when s.origin <> 'inside' then array['messages_only', 'from_outside'] else array['messages_only'] end,
      a.single_value) returning id into mem;
    insert into hippocampus.memory_trace (memory_id, version, content, status, audience_id, stimulus_id)
      values (mem, 1, p.content, 'proposed', s.audience_id, s.id);
  elsif s.origin = 'inside' then
    update hippocampus.memory set warnings = array_remove(warnings, 'from_outside'), changed_at = now() where id = mem;
  end if;
  insert into hippocampus.synapse (percept_id, memory_id, stance, model_version, prompt_version)
    values (p.id, mem, 'supports', p.model_version, p.prompt_version) on conflict do nothing;
  for other in select m.id from hippocampus.rivals(s.id, e, a.id) m where m.id <> mem and r -> 'supersedes' ? m.id::text loop
    insert into hippocampus.synapse (percept_id, memory_id, stance, model_version, prompt_version)
      values (p.id, other, 'supersedes', p.model_version, p.prompt_version) on conflict do nothing;
  end loop;
  for other in select m.id from hippocampus.rivals(s.id, e, a.id) m where m.id <> mem and r -> 'contradicts' ? m.id::text loop
    insert into hippocampus.synapse (percept_id, memory_id, stance, model_version, prompt_version)
      values (p.id, other, 'contradicts', p.model_version, p.prompt_version) on conflict do nothing;
  end loop;
  return mem;
end $$;

-- Takes the evidence away. A memory that has no evidence left goes too.
create function hippocampus.unplace(the_percept uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m uuid; mems uuid[];
begin
  select array_agg(memory_id) into mems from hippocampus.synapse where percept_id = the_percept;
  delete from hippocampus.synapse where percept_id = the_percept;
  foreach m in array coalesce(mems, '{}') loop
    if exists (select from hippocampus.synapse where memory_id = m and stance = 'supports') then
      update hippocampus.memory set changed_at = now() where id = m;
      continue;
    end if;
    perform set_config('app.removal', 'yes', true);
    update cortex.slot set update_pending = true where id in (select slot_id from cortex.slot_memory where memory_id = m);
    delete from cortex.slot_memory where memory_id = m;
    delete from senses.agent_read where memory_id = m;
    delete from cortex.review_item where memory_id = m;
    delete from hippocampus.synapse where memory_id = m;
    delete from hippocampus.memory_trace where memory_id = m;
    delete from hippocampus.memory where id = m;
    perform set_config('app.removal', '', true);
  end loop;
end $$;

create function hippocampus.withdraw(stim uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p record;
begin
  for p in select id from hippocampus.percept where stimulus_id = stim and status <> 'withdrawn' loop
    perform hippocampus.unplace(p.id);
    update hippocampus.percept set status = 'withdrawn', waiting_for = null, content = '', quote = '[removed]',
      quote_start = null, reading = '{}' where id = p.id;
  end loop;
end $$;

create function hippocampus.place_again(stim uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p record;
begin
  for p in select id from hippocampus.percept where stimulus_id = stim and status = 'active' loop
    perform hippocampus.unplace(p.id);
    perform hippocampus.place(p.id);
  end loop;
end $$;

-- Saves everything the AI read in one item. Checks again what may never go wrong, whatever the code before it did.
create function hippocampus.save_reading(stim uuid, readings jsonb, model text, prompt text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  s senses.stimulus; body text; r jsonb; a hippocampus.attribute; pid uuid; waits text; seen uuid[]; now_there uuid[];
begin
  select * into s from senses.stimulus where id = stim for update;
  -- Replaced or deleted while the AI was reading.
  if s.status is distinct from 'pending' then return 'gone'; end if;
  select text into strict body from senses.content where id = substr(s.content_ref, 9)::uuid;
  perform hippocampus.withdraw(stim);
  for r in select * from jsonb_array_elements(readings) loop
    -- T1: an exact quote, from this message.
    if position(r ->> 'quote' in body) = 0 then perform barrier.refuse('The quote is not in the source'); end if;
    waits := r ->> 'waiting_for';
    if waits is null then
      select * into strict a from hippocampus.attribute where id = (r #>> '{reading,attribute_id}')::uuid;
      -- T18: a message never answers a sensitive question.
      if a.is_sensitive and s.source_rank <> 'system' then perform senses.count_dropped(s.connection_id, 'sensitive'); continue; end if;
      -- T17: input from outside never touches how the company works or its rules.
      if a.kind <> 'record' and s.origin <> 'inside' then perform senses.count_dropped(s.connection_id, 'from_outside'); continue; end if;
      if not hippocampus.value_fits(a.value_type, r #>> '{reading,value}') then
        perform senses.count_dropped(s.connection_id, 'value'); continue;
      end if;
      if a.keep_level = 'pointer' then
        -- T19. Someone chose this: the detail stays in the app. Nobody chose yet: it waits.
        if a.owner_id is not null or a.home_connection_id is not null then
          perform senses.count_dropped(s.connection_id, 'pointer'); continue;
        end if;
        waits := 'level';
      else
        -- Another worker answered the same question in the meantime: judge again.
        perform pg_advisory_xact_lock(hashtextextended(hippocampus.root((r #>> '{reading,entity_id}')::uuid) || a.id::text, 3));
        select array_agg(x::uuid) into seen from jsonb_array_elements_text(r -> 'seen') x;
        select array_agg(m.id) into now_there from hippocampus.rivals(stim, (r #>> '{reading,entity_id}')::uuid, a.id) m;
        if not coalesce(now_there, '{}') <@ coalesce(seen, '{}') then
          raise exception 'This question changed in the meantime' using errcode = 'EG409';
        end if;
      end if;
    end if;
    insert into hippocampus.percept (stimulus_id, content, quote, quote_start, reading, observed_at, status, waiting_for,
      model_version, prompt_version)
    values (stim, left(r ->> 'content', 1000), r ->> 'quote', position(r ->> 'quote' in body) - 1, coalesce(r -> 'reading', '{}'),
      s.occurred_at, case when waits is null then 'active' else 'waiting' end, waits, model, prompt) returning id into pid;
    if waits is null then perform hippocampus.place(pid); end if;
  end loop;
  update senses.stimulus set status = 'processed', processed_at = now(), error = null where id = stim;
  delete from senses.job where stimulus_id = stim;
  return 'saved';
end $$;

-- Someone chose how much Engram keeps. What was waiting for that can go on.
create function hippocampus.level_chosen() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p record;
begin
  if new.keep_level <> 'pointer' and old.keep_level = 'pointer' then
    for p in select x.id from hippocampus.percept x join senses.stimulus s on s.id = x.stimulus_id and s.status = 'processed'
        where x.status = 'waiting' and x.waiting_for = 'level' and x.reading ->> 'attribute_id' = new.id::text loop
      update hippocampus.percept set status = 'active', waiting_for = null where id = p.id;
      perform hippocampus.place(p.id);
    end loop;
  end if;
  return null;
end $$;
-- A person who saves a detail that the AI proposed takes care of it from then on, also when it stays a pointer.
create function hippocampus.detail_taken() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_id is null and new.region_id is not null then new.owner_id := barrier.me(); end if;
  return new;
end $$;
create trigger detail_taken before update on hippocampus.attribute
  for each row execute function hippocampus.detail_taken();
create trigger level_chosen after update of keep_level on hippocampus.attribute
  for each row execute function hippocampus.level_chosen();

------------------------------------------------------------------------------- corrections by people

create function hippocampus.can_correct(the_memory uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from hippocampus.memory m where m.id = the_memory
    and m.audience_id in (select barrier.my_audiences())
    and exists (select from cortex.region_scope_region x where x.scope_id = m.scope_id and x.region_id in (select cortex.my_regions('edit'))))
$$;

-- Two names for the same thing. Nothing moves, so taking the link away undoes it completely (W9).
create function hippocampus.merge_entity(from_id uuid, into_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare a hippocampus.entity; b hippocampus.entity;
begin
  select * into a from hippocampus.entity where id = from_id;
  select * into b from hippocampus.entity where id = into_id;
  -- Only what someone may see, and only with the right to edit everything that is known about it.
  if a.id is null or b.id is null or not hippocampus.may_merge(from_id) or not hippocampus.may_merge(into_id) then
    perform barrier.refuse('You cannot join these');
  end if;
  if a.entity_type_id <> b.entity_type_id then raise exception 'These are of different types' using errcode = 'EG400'; end if;
  if hippocampus.root(from_id) = hippocampus.root(into_id) then raise exception 'These are already the same' using errcode = 'EG400'; end if;
  update hippocampus.entity set merged_into_id = hippocampus.root(into_id) where id = from_id;
  perform barrier.audit('merge_entity', 'entity', from_id);
end $$;

create function hippocampus.may_merge(e uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from hippocampus.memory m where e in (m.entity_id, m.value_entity_id))
    and not exists (select from hippocampus.memory m where e in (m.entity_id, m.value_entity_id) and not hippocampus.can_correct(m.id))
$$;

create function hippocampus.split_entity(e uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not hippocampus.may_merge(e) or not exists (select from hippocampus.entity where id = e and merged_into_id is not null) then
    perform barrier.refuse('You cannot undo this');
  end if;
  update hippocampus.entity set merged_into_id = null where id = e;
  perform barrier.audit('split_entity', 'entity', e);
end $$;

-- A fact ended up with the wrong person or client. All its evidence moves along.
create function hippocampus.move_memory(the_memory uuid, called text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare m hippocampus.memory; target uuid; p record; made uuid; t uuid;
begin
  select * into m from hippocampus.memory where id = the_memory;
  if m.id is null or not hippocampus.can_correct(the_memory) then perform barrier.refuse('You cannot change this'); end if;
  select entity_type_id into t from hippocampus.entity where id = m.entity_id;
  target := hippocampus.entity_for(t, called);
  if target = m.entity_id then return the_memory; end if;
  for p in select percept_id as id from hippocampus.synapse where memory_id = the_memory and stance = 'supports' loop
    perform hippocampus.unplace(p.id);
    update hippocampus.percept set reading = (reading - 'same' - 'supersedes' - 'contradicts') || jsonb_build_object('entity_id', target)
      where id = p.id;
    made := hippocampus.place(p.id);
  end loop;
  perform barrier.audit('move_memory', 'memory', made);
  return made;
end $$;

------------------------------------------------------------------------------- finding memories

-- The same rule as the row security on memory. A function can use the search index, and row security cannot.
create function hippocampus.words(content text) returns tsvector
language sql immutable set search_path = '' as $$ select to_tsvector('pg_catalog.simple', content) $$;
create index memory_words on hippocampus.memory using gin (hippocampus.words(content));

create function recall.find_memories(q text, the_entity uuid default null) returns setof uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  words tsquery := websearch_to_tsquery('pg_catalog.simple', q);
  called text := nullif(trim(coalesce(q, '')), '');
  audiences uuid[] := array(select barrier.my_audiences());
  scopes uuid[] := array(select cortex.my_scopes());
  things uuid[];
begin
  if the_entity is not null then
    things := array(select hippocampus.family(the_entity));
    return query select m.id from hippocampus.memory m
      where (m.entity_id = any (things) or m.value_entity_id = any (things)) and m.audience_id = any (audiences)
        and m.scope_id = any (scopes) and m.status <> 'retired' order by m.changed_at desc limit 200;
  elsif called is null then
    return query select m.id from hippocampus.memory m where m.audience_id = any (audiences) and m.scope_id = any (scopes)
      and m.status <> 'retired' order by m.changed_at desc limit 50;
  else
    things := array(select e.id from hippocampus.entity e where e.name operator(public.%) called
      order by public.similarity(e.name, called) desc limit 50);
    -- A word that is in almost everything says little, so then only a part is put in order.
    return query with found as (
      (select m.id, m.changed_at, ts_rank(hippocampus.words(m.content), words) as score from hippocampus.memory m
        where hippocampus.words(m.content) @@ words and m.audience_id = any (audiences) and m.scope_id = any (scopes)
          and m.status <> 'retired' limit 2000)
      union all
      (select m.id, m.changed_at, 0.01 from hippocampus.memory m where m.entity_id = any (things)
        and m.audience_id = any (audiences) and m.scope_id = any (scopes) and m.status <> 'retired' limit 500))
    select f.id from found f group by f.id order by max(f.score) desc, max(f.changed_at) desc limit 50;
  end if;
end $$;
create index memory_changed on hippocampus.memory (changed_at desc);

-- Shows a name where the app wrote an ID.
create function senses.readable(conn uuid, body text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare o record;
begin
  for o in select p.external_ref, p.name from senses.outside_person p where p.connection_id = conn
      and p.external_ref in (select m[1] from regexp_matches(body, '<@([A-Z0-9]+)>', 'g') m) loop
    body := replace(body, '<@' || o.external_ref || '>', '@' || o.name);
  end loop;
  return body;
end $$;

-- The quotes behind a memory, each with a link to its place in the app. Only what this person may read.
create function hippocampus.evidence(the_memory uuid)
returns table (stance text, quote text, author text, said_at timestamptz, system text, space text, link text, source_rank text)
language sql stable security definer set search_path = '' as $$
  select y.stance, senses.readable(s.connection_id, p.quote), senses.author_name(s.connection_id, s.author_ref),
    s.occurred_at, c.system, x.name, c.address || s.url, s.source_rank
  from hippocampus.memory m join hippocampus.synapse y on y.memory_id = m.id
  join hippocampus.percept p on p.id = y.percept_id and p.status = 'active'
  join senses.stimulus s on s.id = p.stimulus_id and s.status not in ('deleted', 'replaced')
  left join senses.connection c on c.id = s.connection_id left join senses.connection_space x on x.id = s.space_id
  where m.id = the_memory
    and m.audience_id in (select barrier.my_audiences()) and m.scope_id in (select cortex.my_scopes())
    and s.audience_id in (select barrier.my_audiences()) and s.scope_id in (select cortex.my_scopes())
  order by s.occurred_at desc limit 50
$$;

-- Where an item is in its app, for people who may read it.
create function senses.link_to(stim uuid) returns text
language sql stable security definer set search_path = '' as $$
  select c.address || s.url from senses.stimulus s join senses.connection c on c.id = s.connection_id
  where s.id = stim and s.audience_id in (select barrier.my_audiences()) and s.scope_id in (select cortex.my_scopes())
$$;

------------------------------------------------------------------------------- what time does

create function senses.daily() returns void
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  -- Text that taught Engram nothing goes after a while.
  delete from senses.content k using senses.stimulus x
    where x.content_ref = 'content:' || k.id and x.status = 'processed' and x.hold_until is null
      and x.received_at < now() - make_interval(days => brainstem.number_setting('keep.unused_input_days')::int)
      and not exists (select from hippocampus.percept p where p.stimulus_id = x.id and p.status <> 'withdrawn');
  -- What waited too long is not coming.
  update hippocampus.percept set status = 'withdrawn', waiting_for = null, content = '', quote = '[removed]', reading = '{}'
    where status = 'waiting' and created_at < now() - interval '30 days';
  delete from brainstem.ai_call where created_at < now() - make_interval(days => brainstem.number_setting('keep.ai_log_days')::int);
  -- Once a day every space is compared with the app, in case a message was missed.
  update senses.connection_space set catch_up_from = now() - interval '2 days', catch_up_lane = 'batch', catch_up_at = null
    where status = 'active' and catch_up_from is null;
end $$;

------------------------------------------------------------------------------- rights

alter table senses.content enable row level security;
alter table senses.job enable row level security;
alter table senses.outside_person enable row level security;

grant execute on function senses.receivers(text), senses.receive(jsonb), senses.receive_removal(uuid, text),
  senses.count_dropped(uuid, text, int), senses.catch_up(uuid, timestamptz), senses.want_sync(uuid) to engram_intake;

grant execute on function senses.receive(jsonb), senses.receive_removal(uuid, text), senses.count_dropped(uuid, text, int),
  senses.catch_up(uuid, timestamptz), senses.sync_people(uuid, jsonb), senses.sync_space(uuid, text, text, boolean, text[]),
  senses.close_space(uuid), senses.close_unchecked(), senses.refresh_access(uuid, int), senses.claim(int),
  senses.job_failed(uuid, text, boolean), senses.item_to_read(uuid), senses.daily(), senses.regions_for(uuid, text, text),
  hippocampus.vocabulary(uuid), hippocampus.find_entities(uuid, uuid, text), hippocampus.entity_for(uuid, text),
  hippocampus.propose_attribute(uuid, uuid, jsonb), hippocampus.rivals(uuid, uuid, uuid),
  hippocampus.value_fits(text, text), hippocampus.save_reading(uuid, jsonb, text, text), hippocampus.root(uuid)
  to engram_orchestrator;
grant select, update (failures, retry_at, synced_at, sync_wanted, address, status) on senses.connection to engram_orchestrator;
create policy worker_connections on senses.connection to engram_orchestrator using (true) with check (status <> 'off');
grant select, update (catch_up_from, catch_up_at) on senses.connection_space to engram_orchestrator;
create policy worker_spaces on senses.connection_space to engram_orchestrator using (true) with check (true);
grant insert on brainstem.ai_call to engram_orchestrator;
create policy worker_ai_calls on brainstem.ai_call for insert to engram_orchestrator with check (true);
grant select, update (dispatched_at) on brainstem.event to engram_orchestrator;
create policy worker_events on brainstem.event to engram_orchestrator using (true) with check (true);

grant execute on function senses.retry_failed(uuid), hippocampus.evidence(uuid), senses.link_to(uuid),
  hippocampus.can_correct(uuid), hippocampus.merge_entity(uuid, uuid), hippocampus.split_entity(uuid),
  hippocampus.may_merge(uuid), hippocampus.move_memory(uuid, text), hippocampus.root(uuid),
  recall.find_memories(text, uuid) to engram_web;

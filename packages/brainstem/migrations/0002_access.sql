-- Who may see and do what. The rules here also hold when the application has a bug.
--
-- The application sets app.principal_id in every transaction. Reading goes through row security.
-- Changing access goes only through the functions below, which check the rights and write the audit log.

------------------------------------------------------------------------------- who is asking

create function barrier.me() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from barrier.principal
  where id = nullif(current_setting('app.principal_id', true), '')::uuid
    and status = 'active' and (expires_at is null or expires_at > now())
$$;

create function barrier.my_roles() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select role_id from barrier.principal_role where principal_id = barrier.me()
$$;

create function barrier.my_audiences() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct audience_id from barrier.audience_role where role_id in (select barrier.my_roles())
$$;

create function barrier.is_admin(variadic kinds text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from barrier.role where id in (select barrier.my_roles()) and kind = any (kinds))
$$;

create function barrier.permission_rank(p text) returns int
language sql immutable set search_path = '' as $$
  select array_position(array['read', 'edit', 'approve', 'manage'], p)
$$;

-- The regions where someone has at least this permission. A right on a region also covers the regions
-- inside it, except a sensitive one: that always needs its own approval.
create function cortex.regions_of(who uuid, wanted text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  with recursive direct as (
    select r.id from cortex.region r
    where r.owner_accepted_at is not null and who in (r.owner_id, r.deputy_id)
    union
    select g.region_id from barrier."grant" g
    where g.region_id is not null
      and barrier.permission_rank(g.permission) >= barrier.permission_rank(wanted)
      and (g.expires_at is null or g.expires_at > now())
      and (g.principal_id = who
        or g.role_id in (select role_id from barrier.principal_role where principal_id = who))
  ), covered as (
    select id from direct
    union
    select c.id from cortex.region c join covered p on c.parent_id = p.id where not c.is_sensitive
  )
  select id from covered
  where exists (select from barrier.principal where id = who and status = 'active')
$$;

create function cortex.my_regions(wanted text default 'read') returns setof uuid
language sql stable security definer set search_path = '' as $$
  select cortex.regions_of(barrier.me(), wanted)
$$;

-- The region sets that contain at least one region this person may read.
create function cortex.my_scopes() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct scope_id from cortex.region_scope_region where region_id in (select cortex.my_regions('read'))
$$;

create function cortex.is_owner(the_region uuid, who uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  -- The owner, the stand-in, or the owner of a region above it. Never across a sensitive border.
  with recursive up as (
    select id, parent_id, owner_id, deputy_id, owner_accepted_at, is_sensitive from cortex.region where id = the_region
    union all
    select r.id, r.parent_id, r.owner_id, r.deputy_id, r.owner_accepted_at, r.is_sensitive
    from cortex.region r join up on r.id = up.parent_id where not up.is_sensitive
  )
  select exists (select from up where owner_accepted_at is not null and who in (owner_id, deputy_id))
    and exists (select from barrier.principal where id = who and status = 'active')
$$;

create function cortex.region_holds_data(the_region uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with recursive down as (
    select the_region as id union select r.id from cortex.region r join down on r.parent_id = down.id
  )
  select exists (select from cortex.schema where region_id in (select id from down))
      or exists (select from senses.region_binding where region_id in (select id from down))
      or exists (select from cortex.region_scope_region where region_id in (select id from down))
$$;

-- Rights on one slot, through its region, its schema or the slot itself.
create function cortex.can_slot(the_slot uuid, wanted text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select from cortex.slot s join cortex.schema k on k.id = s.schema_id
    where s.id = the_slot and s.audience_id in (select barrier.my_audiences())
      and (k.region_id in (select cortex.my_regions(wanted))
        or exists (select from barrier."grant" g
          where (g.schema_id = k.id or g.slot_id = s.id)
            and barrier.permission_rank(g.permission) >= barrier.permission_rank(wanted)
            and (g.expires_at is null or g.expires_at > now())
            and (g.principal_id = barrier.me() or g.role_id in (select barrier.my_roles())))))
$$;

create function cortex.my_granted_schemas() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(g.schema_id, s.schema_id) from barrier."grant" g left join cortex.slot s on s.id = g.slot_id
  where g.region_id is null and (g.expires_at is null or g.expires_at > now())
    and (g.principal_id = barrier.me() or g.role_id in (select barrier.my_roles()))
$$;

create function cortex.my_granted_slots() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.id from cortex.slot s join barrier."grant" g on g.slot_id = s.id or g.schema_id = s.schema_id
  where (g.expires_at is null or g.expires_at > now())
    and (g.principal_id = barrier.me() or g.role_id in (select barrier.my_roles()))
$$;

-- A schema is visible when it is empty or when at least one slot is. Its name alone could give something away.
create function cortex.schema_has_visible_part(k uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select from cortex.slot where schema_id = k)
      or exists (select from cortex.slot where schema_id = k and audience_id in (select barrier.my_audiences()))
$$;

------------------------------------------------------------------------------- audit log

create function barrier.audit(what text, tbl text, target uuid, why text default null, trace uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  who uuid := nullif(current_setting('app.principal_id', true), '')::uuid;
  sess uuid := nullif(current_setting('app.session_id', true), '')::uuid;
  c smallint := abs(pg_catalog.hashtext(coalesce(who::text, '')) % 16);
  prev barrier.audit_head;
  moment timestamptz := pg_catalog.clock_timestamp();
  h bytea;
begin
  select * into strict prev from barrier.audit_head where chain = c for update;
  h := pg_catalog.sha256(prev.hash || pg_catalog.convert_to(concat_ws('|', prev.chain_no + 1, who, sess, what, tbl,
    target, why, trace, extract(epoch from moment)), 'UTF8'));
  insert into barrier.audit_log (principal_id, session_id, action, target_table, target_id, reason, trace_id,
    created_at, chain, chain_no, previous_hash, hash)
  values (who, sess, what, tbl, target, why, trace, moment, c, prev.chain_no + 1, prev.hash, h);
  update barrier.audit_head set chain_no = prev.chain_no + 1, hash = h where chain = c;
end $$;

-- Returns the lines that were changed, or whose previous line is missing.
create function barrier.audit_check() returns table (chain smallint, chain_no bigint, problem text)
language sql stable security definer set search_path = '' as $$
  with l as (
    select *, lag(a.hash) over w as before, lag(a.chain_no) over w as before_no
    from barrier.audit_log a window w as (partition by a.chain order by a.chain_no)
  )
  select l.chain, l.chain_no, 'changed' from l
  where l.hash <> sha256(l.previous_hash || convert_to(concat_ws('|', l.chain_no, l.principal_id, l.session_id,
    l.action, l.target_table, l.target_id, l.reason, l.trace_id, extract(epoch from l.created_at)), 'UTF8'))
  union all
  select l.chain, l.chain_no, 'missing before' from l
  where l.before_no is not null and (l.before_no <> l.chain_no - 1 or l.before <> l.previous_hash)
  union all
  select h.chain, h.chain_no, 'missing at the end' from barrier.audit_head h
  where h.chain_no > 0 and not exists (select from l where l.chain = h.chain and l.chain_no = h.chain_no and l.hash = h.hash)
$$;

create function brainstem.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception '% only accepts new rows', tg_table_name using errcode = 'EG001';
end $$;
create trigger append_only before update or delete on barrier.audit_log
  for each row execute function brainstem.refuse_change();
create trigger no_truncate before truncate on barrier.audit_log
  for each statement execute function brainstem.refuse_change();

-- Old versions never change. Only the removal of personal data may empty a text.
create function brainstem.trace_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and current_setting('app.removal', true) = 'yes' then return new; end if;
  raise exception '% only accepts new rows', tg_table_name using errcode = 'EG001';
end $$;
create trigger append_only before update or delete on cortex.slot_trace
  for each row execute function brainstem.trace_guard();
create trigger append_only before update or delete on hippocampus.memory_trace
  for each row execute function brainstem.trace_guard();

create function brainstem.emit(what text, subject uuid, trace uuid) returns void
language sql security definer set search_path = '' as $$
  insert into brainstem.event (name, subject_id, trace_id) values (what, subject, coalesce(trace, uuidv7()))
$$;

create function barrier.refuse(message text) returns void language plpgsql as $$
begin
  raise exception '%', message using errcode = 'EG403';
end $$;

------------------------------------------------------------------------------- guards on tables

-- A2: agents can only read.
create function barrier.guard_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.permission <> 'read' and exists (
    select from barrier.principal where id = new.principal_id and type <> 'user') then
    perform barrier.refuse('An agent can only read');
  end if;
  if new.role_id is not null and exists (
    select from cortex.region where id = new.region_id and is_sensitive) then
    perform barrier.refuse('A sensitive region needs approval for each person');
  end if;
  return new;
end $$;
create trigger guard before insert or update on barrier."grant"
  for each row execute function barrier.guard_grant();

-- W4 and W5: no writing to a locked slot by the orchestrator, and no writing on top of an unseen version.
create function cortex.guard_slot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.content_md is distinct from old.content_md or new.version <> old.version then
    if new.version <> old.version + 1 then
      raise exception 'The slot has changed in the meantime' using errcode = 'EG409';
    end if;
    if old.locked_at is not null and session_user = 'engram_orchestrator' then
      perform barrier.refuse('The slot is locked by a person');
    end if;
  end if;
  return new;
end $$;
create trigger guard before update on cortex.slot for each row execute function cortex.guard_slot();

create function cortex.guard_region() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    with recursive up as (
      select new.parent_id as id
      union select r.parent_id from cortex.region r join up on r.id = up.id where r.parent_id is not null)
    select from up where id = new.id) then
    raise exception 'A region cannot be inside itself' using errcode = 'EG400';
  end if;
  return new;
end $$;
create trigger guard before insert or update on cortex.region for each row execute function cortex.guard_region();

-- Every employee starts with the role "everyone" and with a role for themselves.
create function barrier.new_principal() returns trigger
language plpgsql security definer set search_path = '' as $$
declare own uuid;
begin
  if new.type = 'user' then
    insert into barrier.principal_role select new.id, id from barrier.role where kind = 'everyone';
    insert into barrier.role (name, kind) values (new.id::text, 'person') returning id into own;
    insert into barrier.principal_role values (new.id, own);
  end if;
  return new;
end $$;
create trigger roles after insert on barrier.principal for each row execute function barrier.new_principal();

create function barrier.disabled_principal() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'disabled' and old.status <> 'disabled' then
    update barrier.session set revoked_at = now() where principal_id = new.id and revoked_at is null;
    update barrier.agent_session set revoked_at = now()
      where new.id in (agent_id, acts_for_id) and revoked_at is null;
    perform brainstem.emit('principal.disabled', new.id, null);
  end if;
  return new;
end $$;
create trigger sessions after update of status on barrier.principal
  for each row execute function barrier.disabled_principal();

insert into barrier.role (name, kind) values
  ('Everyone', 'everyone'), ('System admin', 'system_admin'), ('Access admin', 'access_admin'),
  ('Connection admin', 'connection_admin'), ('Security officer', 'security_officer'), ('Auditor', 'auditor');
with a as (insert into barrier.audience (name) values ('Everyone') returning id)
insert into barrier.audience_role select a.id, r.id from a, barrier.role r where r.kind = 'everyone';

create function barrier.everyone() returns uuid
language sql stable security definer set search_path = '' as $$
  select ar.audience_id from barrier.audience_role ar join barrier.role r on r.id = ar.role_id
  where r.kind = 'everyone' order by ar.audience_id limit 1
$$;

create function cortex.scope_for(regions uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  ids uuid[] := (select array_agg(distinct r order by r) from unnest(regions) r);
  print text := array_to_string(ids, ',');
  found_id uuid;
begin
  if ids is null then raise exception 'A scope needs a region' using errcode = 'EG400'; end if;
  insert into cortex.region_scope (fingerprint) values (print) on conflict do nothing returning id into found_id;
  if found_id is null then
    select id into found_id from cortex.region_scope where fingerprint = print;
  else
    insert into cortex.region_scope_region select found_id, r from unnest(ids) r;
  end if;
  return found_id;
end $$;

-- A5: a memory is never open to more people than its evidence.
create function hippocampus.guard_synapse() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s record; m record;
begin
  select st.audience_id, st.scope_id into strict s
    from hippocampus.percept p join senses.stimulus st on st.id = p.stimulus_id where p.id = new.percept_id;
  select audience_id, scope_id into strict m from hippocampus.memory where id = new.memory_id;
  if m.audience_id <> s.audience_id and exists (
    select role_id from barrier.audience_role where audience_id = m.audience_id
    except select role_id from barrier.audience_role where audience_id = s.audience_id)
    and not exists (select from barrier.audience_role ar join barrier.role r on r.id = ar.role_id
      where ar.audience_id = s.audience_id and r.kind = 'everyone') then
    perform barrier.refuse('This evidence is for a smaller audience than the memory');
  end if;
  if m.scope_id <> s.scope_id and exists (
    select region_id from cortex.region_scope_region where scope_id = m.scope_id
    except select region_id from cortex.region_scope_region where scope_id = s.scope_id) then
    perform barrier.refuse('This evidence belongs to fewer regions than the memory');
  end if;
  return new;
end $$;
create trigger guard before insert or update on hippocampus.synapse
  for each row execute function hippocampus.guard_synapse();

------------------------------------------------------------------------------- giving access

create function barrier.apply_approval(a barrier.approval) returns void
language plpgsql security definer set search_path = '' as $$
declare g jsonb := a.payload;
begin
  case a.action
  when 'grant_access' then
    insert into barrier."grant" (principal_id, role_id, permission, region_id, approved_by_id, expires_at)
    values ((g ->> 'principal_id')::uuid, (g ->> 'role_id')::uuid, g ->> 'permission', a.region_id,
      a.approved_by_id, (g ->> 'expires_at')::timestamptz)
    on conflict (principal_id, role_id, permission, region_id, schema_id, slot_id)
      do update set approved_by_id = excluded.approved_by_id, confirmed_at = now(), expires_at = excluded.expires_at;
    perform brainstem.emit('access.granted', a.region_id, a.id);
  when 'assign_owner' then
    -- The new owner still has to accept. Until then the old owner stays.
    insert into barrier.approval (action, target_table, target_id, region_id, payload, needs, needs_person_id,
      requested_by_id, expires_at)
    values ('accept_ownership', 'region', a.region_id, a.region_id, g, 'person', (g ->> 'owner_id')::uuid,
      a.requested_by_id, now() + interval '30 days');
  when 'accept_ownership' then
    update cortex.region set owner_id = (g ->> 'owner_id')::uuid, deputy_id = (g ->> 'deputy_id')::uuid,
      owner_accepted_at = now() where id = a.region_id;
    perform brainstem.emit('region.owner_changed', a.region_id, a.id);
  when 'make_admin' then
    insert into barrier.principal_role
      select (g ->> 'principal_id')::uuid, id from barrier.role
      where kind in (select jsonb_array_elements_text(g -> 'kinds')) on conflict do nothing;
    perform brainstem.emit('admin.added', (g ->> 'principal_id')::uuid, a.id);
  when 'change_setting' then
    update brainstem.setting set value = g -> 'value', changed_by_id = a.requested_by_id, changed_at = now()
      where key = g ->> 'key';
    perform brainstem.emit('setting.changed', null, a.id);
  when 'connect_app' then
    update senses.connection set status = 'active' where id = a.target_id;
    perform brainstem.emit('connection.approved', a.target_id, a.id);
  when 'bind_region' then
    insert into senses.region_binding (connection_id, part, selector, region_id, approved_by_id)
    values ((g ->> 'connection_id')::uuid, g ->> 'part', coalesce(g ->> 'selector', ''), a.region_id, a.approved_by_id)
    on conflict do nothing;
    perform brainstem.emit('binding.changed', (g ->> 'connection_id')::uuid, a.id);
  else
    -- access_request, export, bulk_undo and open_audit are carried out by the application after approval.
    perform brainstem.emit('approval.granted', a.id, a.id);
  end case;
end $$;

create function barrier.can_decide(a barrier.approval) returns boolean
language sql stable security definer set search_path = '' as $$
  select barrier.me() is not null and a.status = 'open' and a.expires_at > now()
    and a.requested_by_id <> barrier.me()
    -- Nobody approves access or a role for themselves either.
    and ((a.payload ->> 'principal_id') is distinct from barrier.me()::text)
    and case a.needs
      when 'region_owner' then cortex.is_owner(a.region_id, barrier.me())
      when 'person' then a.needs_person_id = barrier.me()
      else barrier.is_admin(a.needs) end
$$;

create function barrier.decide(the_approval uuid, approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare a barrier.approval;
begin
  select * into a from barrier.approval where id = the_approval for update;
  if a.id is null or not barrier.can_decide(a) then
    perform barrier.refuse('You cannot decide this');
  end if;
  update barrier.approval set status = case when approve then 'approved' else 'refused' end,
    approved_by_id = barrier.me(), decided_at = now() where id = the_approval returning * into a;
  if approve then perform barrier.apply_approval(a); end if;
  perform barrier.audit(case when approve then 'approve.' else 'refuse.' end || a.action, a.target_table,
    coalesce(a.target_id, a.region_id), a.reason);
end $$;

create function barrier.ask(act text, tbl text, target uuid, the_region uuid, data jsonb, why text, need text,
  days int default 1) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  if barrier.me() is null then perform barrier.refuse('Not signed in'); end if;
  insert into barrier.approval (action, target_table, target_id, region_id, payload, reason, needs,
    requested_by_id, expires_at)
  values (act, tbl, target, the_region, data, why, need, barrier.me(), now() + make_interval(days => days))
  returning id into made;
  perform barrier.audit('ask.' || act, tbl, coalesce(target, the_region), why);
  perform brainstem.emit('approval.asked', made, made);
  return made;
end $$;

-- Give a person or group access to a region. The owner may do this alone, up to 50 people.
create function barrier.give_access(the_region uuid, person uuid, grp uuid, perm text, ends timestamptz, why text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  me uuid := barrier.me();
  people int;
  data jsonb := jsonb_build_object('principal_id', person, 'role_id', grp, 'permission', perm, 'expires_at', ends);
  a barrier.approval;
begin
  if num_nonnulls(person, grp) <> 1 or barrier.permission_rank(perm) is null then
    raise exception 'Choose one person or one group' using errcode = 'EG400';
  end if;
  select count(*) into people from barrier.principal_role where role_id = grp;
  if cortex.is_owner(the_region, me) then
    if people > 50 then
      perform barrier.ask('grant_access', 'region', the_region, the_region, data, why, 'access_admin');
      return 'waiting';
    end if;
    if person = me then perform barrier.refuse('You cannot give yourself access'); end if;
    a.region_id := the_region; a.action := 'grant_access'; a.payload := data; a.approved_by_id := me; a.id := uuidv7();
    perform barrier.apply_approval(a);
    perform barrier.audit('grant_access', 'region', the_region, why);
    return 'done';
  elsif barrier.is_admin('access_admin') then
    perform barrier.ask('grant_access', 'region', the_region, the_region, data, why, 'region_owner', 14);
    return 'waiting';
  end if;
  perform barrier.refuse('Only the owner of the region or an admin can do this');
end $$;

create function barrier.end_access(grant_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare g barrier."grant";
begin
  select * into g from barrier."grant" where id = grant_id;
  if g.id is null or not (cortex.is_owner(g.region_id, barrier.me()) or barrier.is_admin('access_admin', 'security_officer')) then
    perform barrier.refuse('You cannot end this access');
  end if;
  delete from barrier."grant" where id = grant_id;
  perform barrier.audit('end_access', 'region', g.region_id);
  perform brainstem.emit('access.ended', g.region_id, null);
end $$;

-- Someone describes in their own words what they miss. The answer never says whether it exists.
create function barrier.request_access(words text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform barrier.ask('access_request', 'principal', barrier.me(), null, '{}', words, 'access_admin', 30);
end $$;

-- An admin passes the request on to the owner of a region. The admin cannot approve it.
create function barrier.pass_on(request uuid, the_region uuid, perm text default 'read') returns void
language plpgsql security definer set search_path = '' as $$
declare a barrier.approval;
begin
  select * into a from barrier.approval where id = request and action = 'access_request' for update;
  if a.id is null or not barrier.can_decide(a) then perform barrier.refuse('You cannot decide this'); end if;
  update barrier.approval set status = 'approved', approved_by_id = barrier.me(), decided_at = now() where id = request;
  insert into barrier.approval (action, target_table, target_id, region_id, payload, reason, needs, requested_by_id, expires_at)
  values ('grant_access', 'region', the_region, the_region, jsonb_build_object('principal_id', a.requested_by_id,
    'permission', perm), a.reason, 'region_owner', barrier.me(), now() + interval '14 days');
  perform barrier.audit('pass_on', 'region', the_region);
end $$;

create function cortex.create_region(region_name text, parent uuid, sensitive boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  if not (barrier.is_admin('access_admin') or (parent is not null and cortex.is_owner(parent, barrier.me()))) then
    perform barrier.refuse('Only an admin or the owner of the region above can do this');
  end if;
  insert into cortex.region (name, parent_id, is_sensitive) values (trim(region_name), parent, sensitive) returning id into made;
  perform barrier.audit('create_region', 'region', made);
  perform brainstem.emit('region.created', made, null);
  return made;
end $$;

create function cortex.rename_region(the_region uuid, region_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (barrier.is_admin('access_admin') or cortex.is_owner(the_region, barrier.me())) then
    perform barrier.refuse('Only an admin or the owner can do this');
  end if;
  update cortex.region set name = trim(region_name) where id = the_region;
  perform barrier.audit('rename_region', 'region', the_region);
end $$;

create function cortex.propose_owner(the_region uuid, new_owner uuid, new_deputy uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := barrier.me();
  now_owner uuid;
  has_data boolean := cortex.region_holds_data(the_region);
  data jsonb := jsonb_build_object('owner_id', new_owner, 'deputy_id', new_deputy);
begin
  select owner_id into now_owner from cortex.region where id = the_region and owner_accepted_at is not null;
  if not (barrier.is_admin('access_admin') or cortex.is_owner(the_region, me)) then
    perform barrier.refuse('Only an admin or the owner can do this');
  end if;
  if now_owner = me and new_owner = me then
    update cortex.region set deputy_id = new_deputy where id = the_region;
    perform barrier.audit('change_deputy', 'region', the_region, why);
    return 'done';
  end if;
  if has_data and new_owner = me then
    perform barrier.refuse('You cannot make yourself owner of a region that holds knowledge');
  end if;
  if not has_data and new_owner = me then
    -- An empty region: nothing can leak yet.
    update cortex.region set owner_id = me, deputy_id = new_deputy, owner_accepted_at = now() where id = the_region;
    perform barrier.audit('own_empty_region', 'region', the_region, why);
    return 'done';
  end if;
  if not has_data or cortex.is_owner(the_region, me) then
    insert into barrier.approval (action, target_table, target_id, region_id, payload, reason, needs,
      needs_person_id, requested_by_id, expires_at)
    values ('accept_ownership', 'region', the_region, the_region, data, why, 'person', new_owner, me, now() + interval '30 days');
    perform barrier.audit('propose_owner', 'region', the_region, why);
    return 'waiting';
  end if;
  -- A region with knowledge: the present owner decides, or a second admin when there is none.
  perform barrier.ask('assign_owner', 'region', the_region, the_region, data, why,
    case when exists (select from barrier.principal p join cortex.region r on p.id in (r.owner_id, r.deputy_id)
      where r.id = the_region and r.owner_accepted_at is not null and p.status = 'active')
    then 'region_owner' else 'access_admin' end, 14);
  return 'waiting';
end $$;

-- The first admin comes in with the one-time code of the installation.
create function barrier.first_admin(code bytea) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(7001);
  update barrier.setup_code set used_at = now()
    where code_hash = code and purpose = 'first_admin' and used_at is null and expires_at > now();
  if not found or exists (select from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
      where r.kind not in ('everyone', 'group', 'space', 'person')) then
    perform barrier.refuse('This code is not valid');
  end if;
  insert into barrier.principal_role select barrier.me(), id from barrier.role
    where kind in ('system_admin', 'access_admin', 'connection_admin', 'security_officer') and barrier.me() is not null;
  perform barrier.audit('first_admin', 'principal', barrier.me());
end $$;

create function barrier.admin_count() returns int
language sql stable security definer set search_path = '' as $$
  select count(distinct pr.principal_id)::int from barrier.principal_role pr
  join barrier.role r on r.id = pr.role_id join barrier.principal p on p.id = pr.principal_id
  where r.kind = 'access_admin' and p.status = 'active'
$$;

create function barrier.make_admin(person uuid, kinds text[], why text) returns text
language plpgsql security definer set search_path = '' as $$
declare data jsonb := jsonb_build_object('principal_id', person, 'kinds', kinds); a barrier.approval;
begin
  if not barrier.is_admin('access_admin') or person = barrier.me() then
    perform barrier.refuse('Another admin has to do this');
  end if;
  if kinds = '{}' or not kinds <@ array['system_admin', 'access_admin', 'connection_admin', 'security_officer', 'auditor'] then
    raise exception 'Unknown role' using errcode = 'EG400';
  end if;
  perform pg_advisory_xact_lock(7001);
  if barrier.admin_count() = 1 then
    -- The very first admin names the second one alone. After that it always takes two.
    a.action := 'make_admin'; a.payload := data; a.id := uuidv7();
    perform barrier.apply_approval(a);
    perform barrier.audit('second_admin', 'principal', person, why);
    return 'done';
  end if;
  perform barrier.ask('make_admin', 'principal', person, null, data, why, 'access_admin');
  return 'waiting';
end $$;

create function barrier.end_admin(person uuid, admin_kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('access_admin', 'security_officer') then perform barrier.refuse('Only an admin can do this'); end if;
  perform pg_advisory_xact_lock(7001);
  if admin_kind = 'access_admin' and barrier.admin_count() <= 2 then
    perform barrier.refuse('There must be at least two admins');
  end if;
  delete from barrier.principal_role where principal_id = person
    and role_id = (select id from barrier.role where kind = admin_kind and kind not in ('everyone', 'group', 'space', 'person'));
  perform barrier.audit('end_admin', 'principal', person, admin_kind);
end $$;

create function brainstem.change_setting(setting_key text, new_value jsonb, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare s brainstem.setting;
begin
  if not barrier.is_admin('system_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  select * into s from brainstem.setting where key = setting_key;
  if s.key is null then raise exception 'Unknown setting' using errcode = 'EG400'; end if;
  if s.needs_second then
    perform barrier.ask('change_setting', 'setting', null, null,
      jsonb_build_object('key', setting_key, 'value', new_value), why, 'system_admin');
    return 'waiting';
  end if;
  update brainstem.setting set value = new_value, changed_by_id = barrier.me(), changed_at = now() where key = setting_key;
  perform barrier.audit('change_setting', 'setting', null, setting_key);
  perform brainstem.emit('setting.changed', null, null);
  return 'done';
end $$;

create function senses.add_connection(app_system text, app_name text, app_mode text, secret text, why text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare app uuid; made uuid;
begin
  if not barrier.is_admin('connection_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  if barrier.admin_count() < 2 then perform barrier.refuse('Name a second admin first'); end if;
  insert into barrier.principal (type, name) values ('app', app_name) returning id into app;
  insert into senses.connection (principal_id, system, mode, secret_ref, owner_id)
    values (app, app_system, app_mode, secret, barrier.me()) returning id into made;
  perform barrier.ask('connect_app', 'connection', made, null, '{}', why, 'connection_admin', 14);
  return made;
end $$;

create function senses.set_connection_status(conn uuid, wanted text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('connection_admin', 'system_admin', 'security_officer') then
    perform barrier.refuse('Only an admin can do this');
  end if;
  if wanted not in ('active', 'paused') then raise exception 'Unknown status' using errcode = 'EG400'; end if;
  -- Stopping is always possible. Starting only works for an app that was approved before.
  update senses.connection set status = wanted where id = conn and status in ('active', 'paused', 'failing');
  if not found then perform barrier.refuse('This app has not been approved'); end if;
  perform barrier.audit('connection_' || wanted, 'connection', conn);
end $$;

create function senses.bind_region(conn uuid, what text, which text, the_region uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  data jsonb := jsonb_build_object('connection_id', conn, 'part', what, 'selector', coalesce(which, ''));
  a barrier.approval;
begin
  if cortex.is_owner(the_region, barrier.me()) and barrier.is_admin('connection_admin') then
    a.action := 'bind_region'; a.payload := data; a.region_id := the_region; a.approved_by_id := barrier.me(); a.id := uuidv7();
    perform barrier.apply_approval(a);
    perform barrier.audit('bind_region', 'region', the_region, why);
    return 'done';
  end if;
  if not barrier.is_admin('connection_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  perform barrier.ask('bind_region', 'region', the_region, the_region, data, why, 'region_owner', 14);
  return 'waiting';
end $$;

create function senses.unbind_region(binding uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b senses.region_binding;
begin
  select * into b from senses.region_binding where id = binding;
  if b.id is null or not (barrier.is_admin('connection_admin') or cortex.is_owner(b.region_id, barrier.me())) then
    perform barrier.refuse('You cannot change this link');
  end if;
  delete from senses.region_binding where id = binding;
  perform barrier.audit('unbind_region', 'region', b.region_id);
  perform brainstem.emit('binding.changed', b.connection_id, null);
end $$;

------------------------------------------------------------------------------- schemas and slots

create function cortex.create_schema(the_region uuid, schema_name text, when_to_use text, applies text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid; reg cortex.region;
begin
  select * into reg from cortex.region where id = the_region;
  if reg.id is null or the_region not in (select cortex.my_regions('manage')) then
    perform barrier.refuse('Only the owner of the region can do this');
  end if;
  insert into cortex.schema (region_id, name, use_when, applies_to, owner_id, created_by_id)
    values (the_region, trim(schema_name), coalesce(when_to_use, ''), applies, coalesce(reg.owner_id, barrier.me()), barrier.me())
    returning id into made;
  perform barrier.audit('create_schema', 'schema', made);
  perform brainstem.emit('schema.created', made, null);
  return made;
end $$;

create function cortex.create_slot(k uuid, kind text, slot_name text, aud uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid; a uuid := coalesce(aud, barrier.everyone());
begin
  if not exists (select from cortex.schema where id = k and status = 'active'
      and region_id in (select cortex.my_regions('edit')))
    or a not in (select barrier.my_audiences()) then
    perform barrier.refuse('You cannot add to this schema');
  end if;
  insert into cortex.slot (schema_id, slot_type, name, audience_id) values (k, kind, trim(slot_name), a) returning id into made;
  insert into cortex.slot_trace (slot_id, version, content_md, audience_id, changed_by_id) values (made, 1, '', a, barrier.me());
  perform barrier.audit('create_slot', 'slot', made);
  return made;
end $$;

-- A person edits a slot. The text, its history, the lock, the stimulus and the event are saved together.
create function cortex.save_slot(the_slot uuid, base_version int, new_text text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  s cortex.slot; k cortex.schema; me uuid := barrier.me(); stim uuid := uuidv7(); trace uuid := uuidv7();
begin
  if me is null or not cortex.can_slot(the_slot, 'edit') then perform barrier.refuse('You cannot edit this text'); end if;
  select * into s from cortex.slot where id = the_slot for update;
  select * into k from cortex.schema where id = s.schema_id;
  if s.version <> base_version then
    raise exception 'Someone changed this text in the meantime' using errcode = 'EG409';
  end if;
  if s.content_md = new_text then return s.version; end if;
  update cortex.slot set content_md = new_text, version = version + 1, locked_by_id = me, locked_at = now(),
    changed_at = now() where id = the_slot;
  insert into senses.stimulus (id, principal_id, author_ref, kind, record_type, external_ref, source_version, content_hash,
    content_ref, audience_id, scope_id, source_rank, origin, changed_by_type, trace_id, occurred_at)
  values (stim, me, 'person:' || me, 'manual_edit', 'slot', the_slot::text, (s.version + 1)::text,
    pg_catalog.sha256(pg_catalog.convert_to(new_text, 'UTF8')), 'slot_trace:' || the_slot || ':' || (s.version + 1),
    s.audience_id, cortex.scope_for(array[k.region_id]), 'person', 'inside', 'person', trace, now());
  insert into cortex.slot_trace (slot_id, version, content_md, audience_id, changed_by_id, stimulus_id)
    values (the_slot, s.version + 1, new_text, s.audience_id, me, stim);
  perform barrier.audit('save_slot', 'slot', the_slot, null, trace);
  perform brainstem.emit('slot.updated', the_slot, trace);
  perform brainstem.emit('stimulus.received', stim, trace);
  return s.version + 1;
end $$;

create function cortex.release_slot(the_slot uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not cortex.can_slot(the_slot, 'edit') then perform barrier.refuse('You cannot edit this text'); end if;
  update cortex.slot set locked_by_id = null, locked_at = null where id = the_slot;
  perform barrier.audit('release_slot', 'slot', the_slot);
end $$;

-- Someone who may read but not edit can suggest a text. The owner decides.
create function cortex.suggest(the_slot uuid, new_text text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid; s cortex.slot; owner uuid;
begin
  if not cortex.can_slot(the_slot, 'read') then perform barrier.refuse('This does not exist or is not included'); end if;
  select * into s from cortex.slot where id = the_slot;
  select k.owner_id into owner from cortex.schema k where k.id = s.schema_id;
  update cortex.review_item set status = 'replaced', decided_at = now()
    where slot_id = the_slot and suggested_by_id = barrier.me() and status = 'open';
  insert into cortex.review_item (slot_id, base_version, reason, proposed_content, suggested_by_id, approver_id)
    values (the_slot, s.version, 'suggestion', new_text, barrier.me(), owner) returning id into made;
  perform barrier.audit('suggest', 'slot', the_slot);
  perform brainstem.emit('review.opened', made, null);
  return made;
end $$;

create function cortex.decide_suggestion(item uuid, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare r cortex.review_item;
begin
  select * into r from cortex.review_item where id = item and status = 'open' and reason = 'suggestion' for update;
  if r.id is null or not cortex.can_slot(r.slot_id, 'edit') then perform barrier.refuse('You cannot decide this'); end if;
  if accept then perform cortex.save_slot(r.slot_id, r.base_version, r.proposed_content); end if;
  update cortex.review_item set status = case when accept then 'accepted' else 'rejected' end, decided_at = now() where id = item;
  perform brainstem.emit('review.decided', item, null);
end $$;

------------------------------------------------------------------------------- the ontology

create function hippocampus.can_manage_type(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select barrier.is_admin('system_admin') or exists (
    select from hippocampus.entity_type where id = t and owner_id = barrier.me())
$$;

create function hippocampus.propose_type(type_name text, meaning text, owner uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  if not (barrier.is_admin('system_admin') or exists (select cortex.my_regions('manage'))) then
    perform barrier.refuse('Only an owner or an admin can do this');
  end if;
  insert into hippocampus.entity_type (name, definition, owner_id) values (trim(type_name), meaning, owner) returning id into made;
  perform barrier.audit('propose_type', 'entity_type', made);
  return made;
end $$;

create function hippocampus.approve_type(t uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- W15: a type counts only after its owner approves it.
  if not exists (select from hippocampus.entity_type where id = t and owner_id = barrier.me()) then
    perform barrier.refuse('Only the owner of this type can approve it');
  end if;
  update hippocampus.entity_type set status = 'active' where id = t and status = 'proposed';
  perform barrier.audit('approve_type', 'entity_type', t);
end $$;

create function hippocampus.save_attribute(a uuid, data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid := a; t uuid; reg uuid := (data ->> 'region_id')::uuid; old hippocampus.attribute;
begin
  if a is not null then
    select * into old from hippocampus.attribute where id = a;
    if old.id is null or not (hippocampus.can_manage_type(old.entity_type_id) or old.owner_id = barrier.me()
        or old.region_id in (select cortex.my_regions('manage'))) then
      perform barrier.refuse('Only the owner can change this');
    end if;
    update hippocampus.attribute set
      name = coalesce(data ->> 'name', name), definition = coalesce(data ->> 'definition', definition),
      kind = coalesce(data ->> 'kind', kind), keep_level = coalesce(data ->> 'keep_level', keep_level),
      is_sensitive = coalesce((data ->> 'is_sensitive')::boolean, is_sensitive) where id = a;
  else
    t := (data ->> 'entity_type_id')::uuid;
    if not (hippocampus.can_manage_type(t) or (reg is not null and reg in (select cortex.my_regions('manage')))) then
      perform barrier.refuse('Only the owner can add this');
    end if;
    insert into hippocampus.attribute (name, definition, kind, entity_type_id, value_type, target_type_id, inverse_name,
      single_value, keep_level, region_id, owner_id, is_sensitive)
    values (trim(data ->> 'name'), data ->> 'definition', data ->> 'kind', t, data ->> 'value_type',
      (data ->> 'target_type_id')::uuid, data ->> 'inverse_name', coalesce((data ->> 'single_value')::boolean, true),
      coalesce(data ->> 'keep_level', 'pointer'), reg, barrier.me(), coalesce((data ->> 'is_sensitive')::boolean, false))
    returning id into made;
  end if;
  perform barrier.audit('save_attribute', 'attribute', made);
  return made;
end $$;

-- W14: a relation must fit the types on both sides.
create function hippocampus.guard_memory() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a hippocampus.attribute; subject uuid; object uuid;
begin
  select * into strict a from hippocampus.attribute where id = new.attribute_id;
  select entity_type_id into strict subject from hippocampus.entity where id = new.entity_id;
  if a.entity_type_id <> subject then perform barrier.refuse('This attribute does not fit this type'); end if;
  if a.value_type = 'entity' then
    select entity_type_id into object from hippocampus.entity where id = new.value_entity_id;
    if object is distinct from a.target_type_id then perform barrier.refuse('This relation does not fit these types'); end if;
  end if;
  -- T19: a detail that belongs in the app is never saved as a fact.
  if a.keep_level = 'pointer' and num_nonnulls(new.value, new.value_entity_id) > 0 then
    perform barrier.refuse('This detail stays in the app');
  end if;
  return new;
end $$;
create trigger guard before insert or update of entity_id, attribute_id, value, value_entity_id
  on hippocampus.memory for each row execute function hippocampus.guard_memory();

-- T2: one question has at most one confirmed answer per audience, set of regions and period.
create extension if not exists btree_gist;
alter table hippocampus.memory add column single boolean not null default true;
alter table hippocampus.memory add constraint one_confirmed_answer exclude using gist (
  entity_id with =, attribute_id with =, audience_id with =, scope_id with =,
  coalesce(region_id, '00000000-0000-0000-0000-000000000000') with =,
  tstzrange(valid_from, valid_to) with &&) where (status = 'confirmed' and single);

------------------------------------------------------------------------------- people

create function barrier.save_preferences(prefs jsonb) returns void
language sql security definer set search_path = '' as $$
  update barrier.principal set preferences = preferences || prefs where id = barrier.me()
$$;

create function barrier.my_sessions() returns table (id uuid, device text, created_at timestamptz, last_seen_at timestamptz, is_this boolean)
language sql stable security definer set search_path = '' as $$
  select id, device, created_at, last_seen_at, id = nullif(current_setting('app.session_id', true), '')::uuid
  from barrier.session where principal_id = barrier.me() and revoked_at is null and expires_at > now()
  order by last_seen_at desc
$$;

create function barrier.end_session(sess uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update barrier.session set revoked_at = now() where id = sess and principal_id = barrier.me() and revoked_at is null;
  if found then perform barrier.audit('end_session', 'session', sess); end if;
end $$;

-- Signing in. The application has checked the identity with the company login first.
create function barrier.sign_in(ref text, mail text, full_name text, token bytea, how text, dev text, hours int, may_create boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p barrier.principal; sess uuid;
begin
  select * into p from barrier.principal where type = 'user' and login_ref = ref;
  if p.id is null then
    -- Someone the directory or an admin added before. The company login has verified the address.
    update barrier.principal set login_ref = ref where type = 'user' and lower(email) = lower(mail) and login_ref is null
      returning * into p;
  end if;
  if p.id is null and may_create then
    insert into barrier.principal (type, name, email, login_ref) values ('user', full_name, mail, ref)
      on conflict do nothing returning * into p;
  end if;
  if p.id is null or p.status <> 'active' then
    insert into brainstem.security_event (kind, severity, principal_id) values ('sign_in_refused', 'low', p.id);
    return null;
  end if;
  insert into barrier.session (principal_id, token_hash, method, device, expires_at)
    values (p.id, token, how, dev, now() + make_interval(hours => hours)) returning id into sess;
  insert into brainstem.security_event (kind, principal_id, detail) values ('signed_in', p.id, jsonb_build_object('method', how));
  return sess;
end $$;

create function barrier.session_of(token bytea) returns table (session_id uuid, principal_id uuid)
language sql volatile security definer set search_path = '' as $$
  update barrier.session s set last_seen_at = now()
  from barrier.principal p
  where s.token_hash = token and s.revoked_at is null and s.expires_at > now()
    and p.id = s.principal_id and p.status = 'active'
  returning s.id, s.principal_id
$$;

create function barrier.whoami() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'email', p.email, 'preferences', p.preferences,
    'admin', coalesce((select jsonb_agg(r.kind order by r.kind) from barrier.role r
      where r.id in (select barrier.my_roles()) and r.kind not in ('everyone', 'group', 'space', 'person')), '[]'),
    'groups', coalesce((select jsonb_agg(r.name order by r.name) from barrier.role r
      where r.id in (select barrier.my_roles()) and r.kind = 'group'), '[]'),
    'owns', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.name) from cortex.region r
      where p.id in (r.owner_id, r.deputy_id) and r.owner_accepted_at is not null), '[]'))
  from barrier.principal p where p.id = barrier.me()
$$;

------------------------------------------------------------------------------- company directory

create function barrier.sync_person(ref text, mail text, full_name text, active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare p uuid;
begin
  update barrier.principal set external_ref = ref where type = 'user' and external_ref is null and lower(email) = lower(mail);
  insert into barrier.principal (type, name, email, external_ref, status)
    values ('user', full_name, mail, ref, case when active then 'active' else 'disabled' end)
  on conflict (external_ref) do update set name = excluded.name, email = excluded.email, status = excluded.status
  returning id into p;
  return p;
end $$;

create function barrier.sync_group(ref text, group_name text, members uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare g uuid;
begin
  insert into barrier.role (name, kind, directory_group_id) values (group_name, 'group', ref)
    on conflict (directory_group_id) do update set name = excluded.name returning id into g;
  delete from barrier.principal_role where role_id = g and principal_id <> all (members);
  insert into barrier.principal_role select m, g from unnest(members) m
    where exists (select from barrier.principal where id = m and type = 'user') on conflict do nothing;
  return g;
end $$;

create function barrier.remove_group(ref text) returns void
language sql security definer set search_path = '' as $$
  delete from barrier.role where directory_group_id = ref and kind = 'group'
$$;

-- The first person is the super admin, who can do everything alone. For other admins, risky actions still need two.
-- A new owner no longer accepts: someone else always decides who owns a region.

alter table barrier.role drop constraint role_kind_check;
alter table barrier.role add constraint role_kind_check check (kind in ('everyone', 'group', 'space', 'person',
  'super_admin', 'system_admin', 'access_admin', 'connection_admin', 'security_officer', 'auditor'));
insert into barrier.role (name, kind) values ('Super admin', 'super_admin');

-- In an existing installation this is the admin who came first.
insert into barrier.principal_role
  select p.id, s.id from barrier.principal p, barrier.role s
  where s.kind = 'super_admin' and p.type = 'user' and p.status = 'active' and exists (
    select from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
    where pr.principal_id = p.id and r.kind = 'access_admin')
  order by p.id limit 1;

-- The super admin counts as every kind of admin.
create or replace function barrier.is_admin(variadic kinds text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from barrier.role where id in (select barrier.my_roles()) and kind = any (kinds || 'super_admin'::text))
$$;

create or replace function barrier.admin_count() returns int
language sql stable security definer set search_path = '' as $$
  select count(distinct pr.principal_id)::int from barrier.principal_role pr
  join barrier.role r on r.id = pr.role_id join barrier.principal p on p.id = pr.principal_id
  where r.kind in ('access_admin', 'super_admin') and p.status = 'active'
$$;

create or replace function barrier.whoami() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'email', p.email, 'preferences', p.preferences,
    'super', barrier.is_admin('super_admin'),
    'admin', coalesce((select jsonb_agg(r.kind order by r.kind) from barrier.role r
      where r.kind not in ('everyone', 'group', 'space', 'person', 'super_admin') and barrier.is_admin(r.kind)), '[]'),
    'groups', coalesce((select jsonb_agg(r.name order by r.name) from barrier.role r
      where r.id in (select barrier.my_roles()) and r.kind = 'group'), '[]'),
    'owns', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.name) from cortex.region r
      where p.id in (r.owner_id, r.deputy_id) and r.owner_accepted_at is not null), '[]'))
  from barrier.principal p where p.id = barrier.me()
$$;

------------------------------------------------------------------------------- owner and stand-in

-- These waited for a yes of the new owner, which no longer exists. The admin names the owner again.
update barrier.approval set status = 'expired' where action = 'accept_ownership' and status = 'open';

create or replace function cortex.propose_owner(the_region uuid, new_owner uuid, new_deputy uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := barrier.me();
  r cortex.region;
  a barrier.approval;
  data jsonb := jsonb_build_object('owner_id', new_owner, 'deputy_id', new_deputy);
begin
  select * into r from cortex.region where id = the_region for update;
  if r.id is null or not (barrier.is_admin('access_admin') or cortex.is_owner(the_region, me)) then
    perform barrier.refuse('Only an admin or the owner can do this');
  end if;
  if new_owner = new_deputy then
    raise exception 'The stand-in has to be someone other than the owner' using errcode = 'EG400';
  end if;
  if exists (select from unnest(array[new_owner, new_deputy]) x where x is not null and not exists (
      select from barrier.principal p where p.id = x and p.type = 'user' and p.status = 'active')) then
    raise exception 'Choose someone with an active account' using errcode = 'EG400';
  end if;
  -- The owner, or the owner of a region above, decides alone. So does an admin while there is no knowledge
  -- in it that could leak, but never about themselves. A stand-in cannot replace the owner.
  if (cortex.is_owner(the_region, me) and me is distinct from r.deputy_id)
    or (barrier.is_admin('access_admin') and not cortex.region_holds_data(the_region)
      and me is distinct from new_owner and me is distinct from new_deputy) then
    a.id := uuidv7(); a.action := 'assign_owner'; a.region_id := the_region; a.payload := data; a.approved_by_id := me;
    perform barrier.apply_approval(a);
    perform barrier.audit('assign_owner', 'region', the_region, why);
    return 'done';
  end if;
  return barrier.ask_or_do('assign_owner', 'region', the_region, the_region, data, why,
    case when exists (select from barrier.principal p where p.id in (r.owner_id, r.deputy_id)
      and r.owner_accepted_at is not null and p.status = 'active') then 'region_owner' else 'access_admin' end, 14);
end $$;

------------------------------------------------------------------------------- asking and deciding

create or replace function barrier.apply_approval(a barrier.approval) returns void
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
    if (g ->> 'principal_id')::uuid <> barrier.me() then
      perform brainstem.emit('access.received', (g ->> 'principal_id')::uuid, a.id);
    end if;
  when 'assign_owner' then
    update cortex.region set owner_id = (g ->> 'owner_id')::uuid,
      deputy_id = nullif(g ->> 'deputy_id', g ->> 'owner_id')::uuid, owner_accepted_at = now() where id = a.region_id;
    perform brainstem.emit('region.owner_changed', a.region_id, a.id);
    if (g ->> 'owner_id')::uuid <> barrier.me() then
      perform brainstem.emit('region.owner_named', (g ->> 'owner_id')::uuid, a.id);
    end if;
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

-- Asks a second person, or does it at once for the super admin. Both are in the audit log.
create function barrier.ask_or_do(act text, tbl text, target uuid, the_region uuid, data jsonb, why text, need text,
  days int default 1) returns text
language plpgsql security definer set search_path = '' as $$
declare a barrier.approval;
begin
  if not barrier.is_admin('super_admin') then
    perform barrier.ask(act, tbl, target, the_region, data, why, need, days);
    return 'waiting';
  end if;
  a.id := uuidv7(); a.action := act; a.target_id := target; a.region_id := the_region; a.payload := data;
  a.requested_by_id := barrier.me(); a.approved_by_id := barrier.me();
  perform barrier.apply_approval(a);
  perform barrier.audit('alone.' || act, tbl, coalesce(target, the_region), why);
  return 'done';
end $$;

create or replace function barrier.can_decide(a barrier.approval) returns boolean
language sql stable security definer set search_path = '' as $$
  select barrier.me() is not null and a.status = 'open' and a.expires_at > now()
    and a.requested_by_id <> barrier.me()
    and (barrier.is_admin('super_admin') or (
      -- Nobody approves access, a role or a region for themselves. The present owner may stay the owner.
      (a.payload ->> 'principal_id') is distinct from barrier.me()::text
      and (barrier.me()::text not in (coalesce(a.payload ->> 'owner_id', ''), coalesce(a.payload ->> 'deputy_id', ''))
        or exists (select from cortex.region r where r.id = a.region_id and r.owner_id = barrier.me() and r.owner_accepted_at is not null))
      and case a.needs
        when 'region_owner' then cortex.is_owner(a.region_id, barrier.me())
        when 'person' then a.needs_person_id = barrier.me()
        else barrier.is_admin(a.needs) end))
$$;

create or replace function barrier.decide(the_approval uuid, approve boolean) returns void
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
  -- It no longer waits for anybody, and whoever asked hears the answer.
  update brainstem.notification set read_at = now() where subject_id = a.id and kind = 'to_decide' and read_at is null;
  perform brainstem.emit('approval.decided', a.id, a.id);
  perform barrier.audit(case when approve then 'approve.' else 'refuse.' end || a.action, a.target_table,
    coalesce(a.target_id, a.region_id), a.reason);
end $$;

-- Every request that waits tells whoever has to decide, wherever it was made.
create function barrier.tell_deciders() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform brainstem.emit('approval.asked', new.id, new.id);
  return new;
end $$;
create trigger tell_deciders after insert on barrier.approval for each row when (new.status = 'open')
  execute function barrier.tell_deciders();

create or replace function barrier.ask(act text, tbl text, target uuid, the_region uuid, data jsonb, why text, need text,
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
  return made;
end $$;

-- Who can decide: the names that someone who waits may ask.
create function barrier.deciders(a barrier.approval) returns text[]
language sql stable security definer set search_path = '' as $$
  with fitting as (
    select p.id, p.name from barrier.principal p where p.status = 'active' and p.id <> a.requested_by_id
      and p.id::text is distinct from a.payload ->> 'principal_id'
      and case a.needs
        when 'region_owner' then cortex.is_owner(a.region_id, p.id)
        when 'person' then p.id = a.needs_person_id
        else exists (select from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
          where pr.principal_id = p.id and r.kind = a.needs) end
  ), bosses as (
    select p.id, p.name from barrier.principal p join barrier.principal_role pr on pr.principal_id = p.id
      join barrier.role r on r.id = pr.role_id
    where r.kind = 'super_admin' and p.status = 'active' and p.id <> a.requested_by_id
      and (a.needs not in ('region_owner', 'person') or not exists (select from fitting))
  )
  select coalesce(array_agg(distinct name order by name), '{}') from (select * from fitting union select * from bosses) x
$$;

create function barrier.waits_for(request uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select barrier.deciders(a) from barrier.approval a
  where a.id = request and a.status = 'open' and (a.requested_by_id = barrier.me() or barrier.can_decide(a))
$$;

-- What still waits for a region, for its owner and for admins.
create function barrier.region_requests() returns table (id uuid, region_id uuid, action text, person text,
  asked_by text, waits_for text[], created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.region_id, a.action, p.name, q.name, barrier.deciders(a), a.created_at
  from barrier.approval a join barrier.principal q on q.id = a.requested_by_id
  left join barrier.principal p on p.id = coalesce(a.payload ->> 'principal_id', a.payload ->> 'owner_id')::uuid
  where a.status = 'open' and a.expires_at > now() and a.region_id is not null
    and (barrier.is_admin('access_admin') or cortex.is_owner(a.region_id, barrier.me()))
  order by a.created_at desc limit 200
$$;

------------------------------------------------------------------------------- the actions that need two people

create or replace function barrier.give_access(the_region uuid, person uuid, grp uuid, perm text, ends timestamptz, why text)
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
  if barrier.is_admin('super_admin') then
    return barrier.ask_or_do('grant_access', 'region', the_region, the_region, data, why, 'access_admin');
  end if;
  select count(*) into people from barrier.principal_role where role_id = grp;
  if cortex.is_owner(the_region, me) then
    if people > 50 then
      return barrier.ask_or_do('grant_access', 'region', the_region, the_region, data, why, 'access_admin');
    end if;
    if person = me then perform barrier.refuse('You cannot give yourself access'); end if;
    a.region_id := the_region; a.action := 'grant_access'; a.payload := data; a.approved_by_id := me; a.id := uuidv7();
    perform barrier.apply_approval(a);
    perform barrier.audit('grant_access', 'region', the_region, why);
    return 'done';
  elsif barrier.is_admin('access_admin') then
    return barrier.ask_or_do('grant_access', 'region', the_region, the_region, data, why, 'region_owner', 14);
  end if;
  perform barrier.refuse('Only the owner of the region or an admin can do this');
end $$;

create or replace function barrier.request_access(words text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if barrier.is_admin('super_admin') then
    raise exception 'You can give yourself access under People and access' using errcode = 'EG400';
  end if;
  perform barrier.ask('access_request', 'principal', barrier.me(), null, '{}', words, 'access_admin', 30);
end $$;

-- An admin passes the request on to the owner of a region, and cannot approve it. The super admin gives the access.
create or replace function barrier.pass_on(request uuid, the_region uuid, perm text default 'read') returns void
language plpgsql security definer set search_path = '' as $$
declare a barrier.approval;
begin
  select * into a from barrier.approval where id = request and action = 'access_request' for update;
  if a.id is null or not barrier.can_decide(a) then perform barrier.refuse('You cannot decide this'); end if;
  update barrier.approval set status = 'approved', approved_by_id = barrier.me(), decided_at = now() where id = request;
  update brainstem.notification set read_at = now() where subject_id = request and kind = 'to_decide' and read_at is null;
  perform barrier.audit('pass_on', 'region', the_region);
  perform barrier.ask_or_do('grant_access', 'region', the_region, the_region,
    jsonb_build_object('principal_id', a.requested_by_id, 'permission', perm), a.reason, 'region_owner', 14);
end $$;

create or replace function barrier.first_admin(code bytea) returns void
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
    where kind = 'super_admin' and barrier.me() is not null;
  perform barrier.audit('first_admin', 'principal', barrier.me());
end $$;

create or replace function barrier.make_admin(person uuid, kinds text[], why text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('access_admin') or (person = barrier.me() and not barrier.is_admin('super_admin')) then
    perform barrier.refuse('Another admin has to do this');
  end if;
  if kinds = '{}' or not kinds <@ array['super_admin', 'system_admin', 'access_admin', 'connection_admin', 'security_officer', 'auditor'] then
    raise exception 'Unknown role' using errcode = 'EG400';
  end if;
  if 'super_admin' = any (kinds) and not barrier.is_admin('super_admin') then
    perform barrier.refuse('Only a super admin can name another one');
  end if;
  return barrier.ask_or_do('make_admin', 'principal', person, null,
    jsonb_build_object('principal_id', person, 'kinds', kinds), why, 'access_admin');
end $$;

create or replace function barrier.end_admin(person uuid, admin_kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('access_admin', 'security_officer') then perform barrier.refuse('Only an admin can do this'); end if;
  perform pg_advisory_xact_lock(7001);
  if admin_kind = 'super_admin' then
    if not barrier.is_admin('super_admin') then perform barrier.refuse('Only a super admin can do this'); end if;
    if not exists (select from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
        join barrier.principal p on p.id = pr.principal_id
        where r.kind = 'super_admin' and p.status = 'active' and p.id <> person) then
      perform barrier.refuse('There must be at least one super admin');
    end if;
  end if;
  delete from barrier.principal_role where principal_id = person
    and role_id = (select id from barrier.role where kind = admin_kind and kind not in ('everyone', 'group', 'space', 'person'));
  perform barrier.audit('end_admin', 'principal', person, admin_kind);
end $$;

create or replace function brainstem.change_setting(setting_key text, new_value jsonb, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare s brainstem.setting;
begin
  if not barrier.is_admin('system_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  select * into s from brainstem.setting where key = setting_key;
  if s.key is null then raise exception 'Unknown setting' using errcode = 'EG400'; end if;
  if s.needs_second then
    return barrier.ask_or_do('change_setting', 'setting', null, null,
      jsonb_build_object('key', setting_key, 'value', new_value), why, 'system_admin');
  end if;
  update brainstem.setting set value = new_value, changed_by_id = barrier.me(), changed_at = now() where key = setting_key;
  perform barrier.audit('change_setting', 'setting', null, setting_key);
  perform brainstem.emit('setting.changed', null, null);
  return 'done';
end $$;

create or replace function senses.add_connection(app_system text, app_name text, app_mode text, secret text, why text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare app uuid; made uuid;
begin
  if not barrier.is_admin('connection_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  insert into barrier.principal (type, name) values ('app', app_name) returning id into app;
  insert into senses.connection (principal_id, system, mode, secret_ref, owner_id)
    values (app, app_system, app_mode, secret, barrier.me()) returning id into made;
  perform barrier.ask_or_do('connect_app', 'connection', made, null, '{}', why, 'connection_admin', 14);
  return made;
end $$;

create or replace function senses.bind_region(conn uuid, what text, which text, the_region uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  data jsonb := jsonb_build_object('connection_id', conn, 'part', what, 'selector', coalesce(which, ''));
  a barrier.approval;
begin
  if not barrier.is_admin('connection_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  if cortex.is_owner(the_region, barrier.me()) then
    a.action := 'bind_region'; a.payload := data; a.region_id := the_region; a.approved_by_id := barrier.me(); a.id := uuidv7();
    perform barrier.apply_approval(a);
    perform barrier.audit('bind_region', 'region', the_region, why);
    return 'done';
  end if;
  return barrier.ask_or_do('bind_region', 'region', the_region, the_region, data, why, 'region_owner', 14);
end $$;

create or replace function hippocampus.approve_type(t uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- W15: a type counts only after its owner approves it.
  if not barrier.is_admin('super_admin')
    and not exists (select from hippocampus.entity_type where id = t and owner_id = barrier.me()) then
    perform barrier.refuse('Only the owner of this type can approve it');
  end if;
  update hippocampus.entity_type set status = 'active' where id = t and status = 'proposed';
  perform barrier.audit('approve_type', 'entity_type', t);
end $$;

-- The super admin may look at once, but only for one person, for one day, with a reason that stays in the log.
create or replace function barrier.ask_look_up(person uuid, why text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
  if not barrier.is_admin('security_officer') then perform barrier.refuse('Only the security officer can ask this'); end if;
  if length(trim(coalesce(why, ''))) < 10 then raise exception 'Give a clear reason' using errcode = 'EG400'; end if;
  if barrier.is_admin('super_admin') then
    insert into barrier.approval (action, target_table, target_id, payload, reason, needs, requested_by_id, status, decided_at, expires_at)
    values ('open_audit', 'principal', person, jsonb_build_object('principal_id', person), why, 'access_admin',
      barrier.me(), 'approved', now(), now() + interval '1 day') returning id into made;
    perform barrier.audit('alone.open_audit', 'principal', person, why);
    return made;
  end if;
  return barrier.ask('open_audit', 'principal', person, null, jsonb_build_object('principal_id', person), why, 'access_admin');
end $$;

-- Whoever is on the list with a whole address may also use it with a plus, such as you+tom@example.com.
create or replace function barrier.may_use_password(mail text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from brainstem.setting s where s.key = 'login' and s.value ->> 'kind' = 'password'
      and (s.value -> 'allowed' ? lower(mail) or s.value -> 'allowed' ? split_part(lower(mail), '@', 2)
        or s.value -> 'allowed' ? regexp_replace(lower(mail), '^([^+@]+)\+[^@]*@', '\1@')
        or exists (select from barrier.principal p where p.type = 'user' and lower(p.email) = lower(mail))))
    and not exists (select from barrier.principal p where p.type = 'user' and lower(p.email) = lower(mail) and p.status <> 'active')
$$;

------------------------------------------------------------------------------- news, in the portal and by mail

create or replace function brainstem.notify_people() returns int
language plpgsql security definer set search_path = '' as $$
declare e record; n int := 0; a barrier.approval;
begin
  for e in select * from brainstem.event where dispatched_at is null and name in
      ('approval.asked', 'approval.decided', 'review.opened', 'access.received', 'region.owner_named', 'admin.added',
        'orchestrator.paused') order by id limit 500 for update skip locked loop
    if e.name = 'approval.asked' then
      select * into a from barrier.approval where id = e.subject_id;
      insert into brainstem.notification (principal_id, kind, subject_id)
      select distinct x.id, 'to_decide', a.id from (
        select a.needs_person_id as id where a.needs = 'person'
        union select r.owner_id from cortex.region r where a.needs = 'region_owner' and r.id = a.region_id
        union select r.deputy_id from cortex.region r where a.needs = 'region_owner' and r.id = a.region_id
        union select pr.principal_id from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
          where r.kind = a.needs or (r.kind = 'super_admin' and (a.needs not in ('region_owner', 'person')
            or not exists (select from cortex.region x where x.id = a.region_id and x.owner_accepted_at is not null)))
      ) x where a.status = 'open' and x.id is not null and x.id <> a.requested_by_id
        and x.id::text is distinct from a.payload ->> 'principal_id';
    elsif e.name = 'approval.decided' then
      insert into brainstem.notification (principal_id, kind, subject_id)
      select requested_by_id, status, id from barrier.approval where id = e.subject_id and status in ('approved', 'refused');
    elsif e.name in ('access.received', 'region.owner_named', 'admin.added') then
      insert into brainstem.notification (principal_id, kind, subject_id)
      select p.id, case e.name when 'access.received' then 'got_access' when 'admin.added' then 'now_admin' else 'now_owner' end, e.trace_id
      from barrier.principal p where p.id = e.subject_id;
    elsif e.name = 'review.opened' then
      insert into brainstem.notification (principal_id, kind, subject_id)
      select approver_id, 'suggestion', id from cortex.review_item where id = e.subject_id and approver_id is not null;
    elsif e.name = 'orchestrator.paused' then
      insert into brainstem.notification (principal_id, kind)
      select distinct pr.principal_id, 'paused' from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
        where r.kind in ('system_admin', 'super_admin');
    end if;
    update brainstem.event set dispatched_at = now() where id = e.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- What still has to go out by mail. Each is handed out once. News that was read already, or is old, is left out.
create function brainstem.take_mails(at_most int default 20) returns table (id uuid, email text, kind text)
language sql volatile security definer set search_path = '' as $$
  update brainstem.notification n set emailed_at = now() from barrier.principal p
  where p.id = n.principal_id and p.status = 'active' and p.email is not null and n.id in (
    select x.id from brainstem.notification x where x.emailed_at is null and x.read_at is null
      and x.created_at > now() - interval '6 hours'
      and x.kind in ('to_decide', 'approved', 'refused', 'got_access', 'now_owner', 'now_admin', 'secret_found')
    order by x.id limit at_most for update skip locked)
  returning n.id, p.email, n.kind
$$;
create function brainstem.mail_later(news uuid) returns void
language sql security definer set search_path = '' as $$
  update brainstem.notification set emailed_at = null where id = news
$$;

grant execute on function barrier.waits_for(uuid), barrier.region_requests() to engram_web;
grant execute on function brainstem.take_mails(int), brainstem.mail_later(uuid) to engram_orchestrator;

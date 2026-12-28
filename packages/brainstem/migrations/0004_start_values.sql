-- The values Engram starts with, and the functions behind the setup and the dashboard.

insert into brainstem.setting (key, value, needs_second) values
  ('company.name', '""', false),
  ('company.countries', '[]', false),
  ('company.language', '"en"', false),
  ('company.people', '{"security_officer": null, "security_stand_in": null, "ai_quality": null}', false),
  ('login', 'null', true),
  ('directory', 'null', true),
  ('session.hours', '12', false),
  ('ai.main_model', '"anthropic:claude-sonnet-5-6"', true),
  ('ai.small_model', '"anthropic:claude-haiku-5-5"', true),
  ('ai.monthly_limit_usd', '100', false),
  ('truth.confirm_share', '0.6', true),
  ('truth.practice_people', '5', true),
  ('truth.weights', '{"system": 1, "document": 0.4, "meeting": 0.3, "message": 0.2, "unverified": 0.1}', true),
  ('truth.half_life_days', '{"system": 7, "document": 180, "meeting": 90, "message": 30, "unverified": 30}', true),
  ('keep.unused_input_days', '30', false),
  ('keep.audit_months', '12', true),
  ('keep.technical_days', '30', false),
  ('keep.ai_log_days', '90', false),
  ('orchestrator.paused', 'false', false),
  ('orchestrator.stop_factor', '5', true),
  ('setup.done', 'false', false);

insert into hippocampus.entity_type (name, definition, status, keep_state) values
  ('Person', 'Someone who works at the company, or whom the company deals with', 'active', 'needs_attention'),
  ('Team', 'A group of people inside the company', 'active', 'needs_attention'),
  ('Client', 'An organisation that buys from the company, or may do so', 'active', 'needs_attention'),
  ('Supplier', 'An organisation the company buys from', 'active', 'needs_attention'),
  ('Project', 'Work with a start, an end and a goal', 'active', 'while_open'),
  ('Product', 'Something the company offers', 'active', 'needs_attention'),
  ('Process', 'The way a recurring activity is done', 'active', 'needs_attention'),
  ('Agreement', 'Something two or more parties agreed on', 'active', 'while_open');

insert into hippocampus.attribute (name, definition, kind, entity_type_id, value_type, target_type_id, inverse_name, single_value, keep_level, is_sensitive)
select a.name, a.definition, a.kind, t.id, a.value_type, x.id, a.inverse, a.single, 'full', a.sensitive
from (values
  ('Person', 'Role', 'What someone is responsible for', 'record', 'text', null, null, true, false),
  ('Person', 'Expertise', 'What someone knows a lot about', 'record', 'text', null, null, false, false),
  ('Person', 'Works in', 'The team someone belongs to', 'record', 'entity', 'Team', 'has members', false, false),
  ('Person', 'Works for', 'The client someone works for', 'record', 'entity', 'Client', 'has contacts', true, false),
  ('Team', 'Is led by', 'Who leads the team', 'record', 'entity', 'Person', 'leads', true, false),
  ('Client', 'Is handled by', 'Who looks after this client', 'record', 'entity', 'Person', 'looks after', true, false),
  ('Client', 'Decision maker', 'Who decides at this client', 'record', 'entity', 'Person', 'decides at', false, false),
  ('Client', 'Agreement or wish', 'What this client asked for or was promised', 'record', 'text', null, null, false, false),
  ('Client', 'Bank account', 'The account this client pays from or is paid on', 'record', 'text', null, null, true, true),
  ('Supplier', 'Delivers', 'What this supplier delivers', 'record', 'text', null, null, false, false),
  ('Supplier', 'Bank account', 'The account this supplier is paid on', 'record', 'text', null, null, true, true),
  ('Project', 'Belongs to', 'The client the project is for', 'record', 'entity', 'Client', 'has projects', true, false),
  ('Project', 'Is led by', 'Who leads the project', 'record', 'entity', 'Person', 'leads', true, false),
  ('Project', 'Go-live date', 'The day the project goes live', 'record', 'date', null, null, true, false),
  ('Project', 'Decision', 'What was decided about this project, and why', 'record', 'text', null, null, false, false),
  ('Product', 'Decision', 'What was decided about this product, and why', 'record', 'text', null, null, false, false),
  ('Product', 'Feedback', 'What clients say about this product', 'record', 'text', null, null, false, false),
  ('Process', 'Usual way of working', 'How people really do this', 'practice', 'text', null, null, false, false),
  ('Process', 'Rule', 'What is allowed or required', 'policy', 'text', null, null, false, false)
) a (type, name, definition, kind, value_type, target, inverse, single, sensitive)
join hippocampus.entity_type t on t.name = a.type left join hippocampus.entity_type x on x.name = a.target;

------------------------------------------------------------------------------- setup

create function barrier.setup_code_valid(code bytea) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from barrier.setup_code where code_hash = code and purpose = 'first_admin'
    and used_at is null and expires_at > now()) and barrier.admin_count() = 0
$$;

-- Before there is an admin, the one-time code gives the right to connect the company login.
create function barrier.setup_login(code bytea, login jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.setup_code_valid(code) then perform barrier.refuse('This code is not valid'); end if;
  update brainstem.setting set value = login, changed_at = now() where key = 'login';
  perform barrier.audit('setup_login', 'setting', null);
end $$;

create function barrier.invite_person(mail text, full_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare p uuid;
begin
  if not barrier.is_admin('access_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  select id into p from barrier.principal where type = 'user' and lower(email) = lower(trim(mail));
  if p is null then
    insert into barrier.principal (type, name, email) values ('user', trim(full_name), lower(trim(mail))) returning id into p;
    perform barrier.audit('invite_person', 'principal', p);
  end if;
  return p;
end $$;

create function brainstem.setup_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'login', (select value is not null and value <> 'null' from brainstem.setting where key = 'login'),
    'admins', barrier.admin_count(),
    'regions', (select count(*) from cortex.region),
    'done', (select value from brainstem.setting where key = 'setup.done'))
$$;

-- Stopping needs no second person. Starting again after an undo does not either.
create function brainstem.pause(stop boolean, why text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('system_admin', 'security_officer') then perform barrier.refuse('Only an admin can do this'); end if;
  update brainstem.setting set value = to_jsonb(stop), changed_by_id = barrier.me(), changed_at = now() where key = 'orchestrator.paused';
  perform barrier.audit(case when stop then 'pause' else 'resume' end, 'setting', null, why);
  perform brainstem.emit(case when stop then 'orchestrator.paused' else 'orchestrator.resumed' end, null, null);
end $$;

------------------------------------------------------------------------------- lists and figures

-- How many people an owner gives access to with one group.
create function barrier.group_sizes() returns table (id uuid, name text, people bigint)
language sql stable security definer set search_path = '' as $$
  select r.id, r.name, (select count(*) from barrier.principal_role pr where pr.role_id = r.id)
  from barrier.role r where r.kind = 'group'
    and (barrier.is_admin('access_admin') or exists (select cortex.my_regions('manage')))
  order by r.name
$$;

create function barrier.admins() returns table (person_id uuid, name text, kinds text[])
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, array_agg(r.kind order by r.kind) from barrier.principal p
  join barrier.principal_role pr on pr.principal_id = p.id join barrier.role r on r.id = pr.role_id
  where r.kind not in ('everyone', 'group', 'space', 'person') and p.status = 'active' and barrier.me() is not null
  group by p.id, p.name order by p.name
$$;

-- Figures for an admin about the whole company, or for an owner about their own region. Never content.
create function recall.dashboard(the_region uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare regions uuid[]; whole boolean := the_region is null;
begin
  if whole and not barrier.is_admin('system_admin') then perform barrier.refuse('Only an admin can see the whole company'); end if;
  if not whole and not barrier.is_admin('system_admin') and the_region not in (select cortex.my_regions('manage')) then
    perform barrier.refuse('This is not your region');
  end if;
  with recursive down as (select the_region as id union select r.id from cortex.region r join down on r.parent_id = down.id)
  select array_agg(id) into regions from down;
  return jsonb_build_object(
    'regions', (select count(*) from cortex.region r where whole or r.id = any (regions)),
    'schemas', (select count(*) from cortex.schema k where k.status = 'active' and (whole or k.region_id = any (regions))),
    'slots', (select count(*) from cortex.slot s join cortex.schema k on k.id = s.schema_id where s.content_md <> ''
      and (whole or k.region_id = any (regions))),
    'memories', (select count(*) from hippocampus.memory m where m.status <> 'retired' and (whole or exists (
      select from cortex.region_scope_region x where x.scope_id = m.scope_id and x.region_id = any (regions)))),
    'without_owner', (select count(*) from cortex.region r where r.owner_accepted_at is null and (whole or r.id = any (regions))),
    'open_suggestions', (select count(*) from cortex.review_item i join cortex.slot s on s.id = i.slot_id
      join cortex.schema k on k.id = s.schema_id where i.status = 'open' and (whole or k.region_id = any (regions))),
    'overdue_review', (select count(*) from cortex.slot s join cortex.schema k on k.id = s.schema_id
      where s.review_by < current_date and (whole or k.region_id = any (regions))),
    'received', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'n', d.n) order by d.day), '[]') from (
      select received_at::date as day, count(*) as n from senses.stimulus st
      where received_at > now() - interval '30 days' and (whole or exists (
        select from cortex.region_scope_region x where x.scope_id = st.scope_id and x.region_id = any (regions)))
      group by 1) d));
end $$;

create function senses.connection_state() returns table (id uuid, system text, name text, status text, owner text,
  last_read_at timestamptz, spaces bigint, spaces_linked bigint, waiting bigint, failed bigint)
language sql stable security definer set search_path = '' as $$
  select c.id, c.system, p.name, c.status, o.name, c.last_read_at,
    (select count(*) from senses.connection_space s where s.connection_id = c.id),
    (select count(*) from senses.connection_space s where s.connection_id = c.id and s.status = 'active'),
    (select count(*) from senses.stimulus s where s.connection_id = c.id and s.status = 'pending'),
    (select count(*) from senses.stimulus s where s.connection_id = c.id and s.status = 'failed')
  from senses.connection c join barrier.principal p on p.id = c.principal_id join barrier.principal o on o.id = c.owner_id
  where barrier.is_admin('connection_admin', 'system_admin', 'security_officer')
$$;

-- Notifications follow from events. They hold a kind and an ID, never content.
create function brainstem.notify_people() returns int
language plpgsql security definer set search_path = '' as $$
declare e record; n int := 0; a barrier.approval;
begin
  for e in select * from brainstem.event where dispatched_at is null and name in
      ('approval.asked', 'review.opened', 'access.granted', 'orchestrator.paused') order by id limit 500 for update skip locked loop
    if e.name = 'approval.asked' then
      select * into a from barrier.approval where id = e.subject_id;
      insert into brainstem.notification (principal_id, kind, subject_id)
      select distinct x.id, 'to_decide', a.id from (
        select a.needs_person_id as id where a.needs = 'person'
        union select r.owner_id from cortex.region r where a.needs = 'region_owner' and r.id = a.region_id
        union select r.deputy_id from cortex.region r where a.needs = 'region_owner' and r.id = a.region_id
        union select pr.principal_id from barrier.principal_role pr join barrier.role r on r.id = pr.role_id where r.kind = a.needs
      ) x where x.id is not null and x.id <> a.requested_by_id;
    elsif e.name = 'review.opened' then
      insert into brainstem.notification (principal_id, kind, subject_id)
      select approver_id, 'suggestion', id from cortex.review_item where id = e.subject_id and approver_id is not null;
    elsif e.name = 'orchestrator.paused' then
      insert into brainstem.notification (principal_id, kind)
      select distinct pr.principal_id, 'paused' from barrier.principal_role pr join barrier.role r on r.id = pr.role_id where r.kind = 'system_admin';
    end if;
    update brainstem.event set dispatched_at = now() where id = e.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- What time does to rights: requests that expire, owners who do not answer.
create function barrier.daily() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update barrier.approval set status = 'expired' where status = 'open' and expires_at < now();
  delete from barrier."grant" where expires_at < now() - interval '30 days';
  delete from barrier.session where expires_at < now() - interval '30 days';
  -- O4: when an owner leaves, the stand-in takes over.
  update cortex.region r set owner_id = deputy_id, deputy_id = null
    where exists (select from barrier.principal p where p.id = r.owner_id and p.status = 'disabled')
      and exists (select from barrier.principal p where p.id = r.deputy_id and p.status = 'active');
  perform brainstem.ensure_partitions();
end $$;

grant execute on function barrier.setup_code_valid(bytea), barrier.setup_login(bytea, jsonb),
  barrier.invite_person(text, text), brainstem.setup_state(), brainstem.pause(boolean, text), barrier.group_sizes(),
  barrier.admins(), recall.dashboard(uuid), senses.connection_state() to engram_web;
grant execute on function brainstem.notify_people(), barrier.daily(), barrier.audit_check(),
  barrier.audit(text, text, uuid, text, uuid) to engram_orchestrator;
grant select, insert, update on brainstem.heartbeat to engram_orchestrator, engram_web;
create policy worker_heartbeat on brainstem.heartbeat to engram_orchestrator using (true) with check (true);
create policy web_heartbeat_write on brainstem.heartbeat to engram_web using (true) with check (true);
grant select on brainstem.setting to engram_orchestrator, engram_intake, engram_directory;
create policy worker_settings on brainstem.setting for select to engram_orchestrator, engram_intake, engram_directory using (true);
grant insert on brainstem.security_event to engram_web, engram_orchestrator, engram_intake, engram_directory;
create policy write_security on brainstem.security_event for insert
  to engram_web, engram_orchestrator, engram_intake, engram_directory with check (true);

------------------------------------------------------------------------------- the admin part needs a fresh sign-in

create function barrier.mark_strong(sess uuid, minutes int) returns void
language sql security definer set search_path = '' as $$
  update barrier.session set strong_until = least(now() + make_interval(mins => minutes), expires_at)
  where id = sess and revoked_at is null
$$;

create function barrier.is_strong() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from barrier.session where id = nullif(current_setting('app.session_id', true), '')::uuid
    and principal_id = barrier.me() and strong_until > now() and revoked_at is null)
$$;

-- The state of a region binding or a person for the directory: people the directory no longer knows.
create function barrier.disable_missing(known text[]) returns int
language plpgsql security definer set search_path = '' as $$
declare n int; total int;
begin
  select count(*) into total from barrier.principal where type = 'user' and external_ref is not null and status = 'active';
  update barrier.principal set status = 'disabled'
    where type = 'user' and external_ref is not null and status = 'active' and external_ref <> all (known);
  get diagnostics n = row_count;
  -- An empty or half answer of the directory must not lock everybody out.
  if n > 5 and n > total / 5 then
    raise exception 'The directory suddenly misses % of % people', n, total using errcode = 'EG400';
  end if;
  return n;
end $$;

grant execute on function barrier.mark_strong(uuid, int), barrier.is_strong() to engram_web;
grant execute on function barrier.disable_missing(text[]) to engram_directory;

------------------------------------------------------------------------------- reading the audit log

-- What employees read is only shown by name after a second person agreed, for one person and one day.
create function barrier.may_look_up(person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from barrier.approval where action = 'open_audit' and status = 'approved'
    and requested_by_id = barrier.me() and target_id = person and decided_at > now() - interval '1 day')
$$;

create function barrier.audit_lines(before uuid, person uuid) returns table (id uuid, action text, target_table text,
  target_id uuid, reason text, created_at timestamptz, by text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not barrier.is_admin('security_officer', 'auditor') then
    perform barrier.refuse('Only the security officer and the auditor can read this');
  end if;
  if person is not null and not barrier.may_look_up(person) then
    perform barrier.refuse('Looking up one person needs a second person first');
  end if;
  return query select l.id, l.action, l.target_table, l.target_id, l.reason, l.created_at,
    case when l.action <> 'read' or person is not null then p.name end
  from barrier.audit_log l left join barrier.principal p on p.id = l.principal_id
  where (before is null or l.id < before) and (person is null or l.principal_id = person)
  order by l.id desc limit 100;
end $$;

create function barrier.ask_look_up(person uuid, why text) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.is_admin('security_officer') then perform barrier.refuse('Only the security officer can ask this'); end if;
  if length(trim(coalesce(why, ''))) < 10 then raise exception 'Give a clear reason' using errcode = 'EG400'; end if;
  return barrier.ask('open_audit', 'principal', person, null, jsonb_build_object('principal_id', person), why, 'access_admin');
end $$;
grant execute on function barrier.audit_lines(uuid, uuid), barrier.ask_look_up(uuid, text) to engram_web;

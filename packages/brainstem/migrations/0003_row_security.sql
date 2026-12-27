-- Which rows each database user may see. Nothing is visible unless a line here allows it.

revoke all on all functions in schema brainstem, barrier, cortex, senses, hippocampus, recall from public;
alter default privileges revoke execute on functions from public;
grant usage on schema brainstem, barrier, cortex, senses, hippocampus, recall
  to engram_web, engram_intake, engram_orchestrator, engram_directory;

do $$
declare t record;
begin
  for t in select c.oid::regclass as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('brainstem', 'barrier', 'cortex', 'senses', 'hippocampus', 'recall')
      and c.relkind in ('r', 'p') loop
    execute format('alter table %s enable row level security', t.name);
  end loop;
end $$;

-- New monthly parts must be closed as well.
create function brainstem.close_new_tables() returns event_trigger
language plpgsql security definer set search_path = '' as $$
declare o record;
begin
  for o in select * from pg_catalog.pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE'
    and schema_name in ('brainstem', 'barrier', 'cortex', 'senses', 'hippocampus', 'recall') loop
    execute pg_catalog.format('alter table %s enable row level security', o.object_identity);
  end loop;
end $$;
create event trigger close_new_tables on ddl_command_end when tag in ('CREATE TABLE')
  execute function brainstem.close_new_tables();

------------------------------------------------------------------------------- the web server

grant execute on function
  barrier.me(), barrier.my_roles(), barrier.my_audiences(), barrier.is_admin(text[]), barrier.permission_rank(text),
  barrier.everyone(), barrier.audit(text, text, uuid, text, uuid), barrier.audit_check(), barrier.refuse(text),
  barrier.can_decide(barrier.approval), barrier.decide(uuid, boolean),
  barrier.give_access(uuid, uuid, uuid, text, timestamptz, text), barrier.end_access(uuid),
  barrier.request_access(text), barrier.pass_on(uuid, uuid, text), barrier.first_admin(bytea), barrier.admin_count(),
  barrier.make_admin(uuid, text[], text), barrier.end_admin(uuid, text), barrier.save_preferences(jsonb),
  barrier.my_sessions(), barrier.end_session(uuid),
  barrier.sign_in(text, text, text, bytea, text, text, int, boolean), barrier.session_of(bytea), barrier.whoami(),
  cortex.my_regions(text), cortex.my_scopes(), cortex.is_owner(uuid, uuid), cortex.can_slot(uuid, text),
  cortex.my_granted_schemas(), cortex.my_granted_slots(), cortex.schema_has_visible_part(uuid),
  cortex.create_region(text, uuid, boolean), cortex.rename_region(uuid, text), cortex.propose_owner(uuid, uuid, uuid, text),
  cortex.create_schema(uuid, text, text, text), cortex.create_slot(uuid, text, text, uuid),
  cortex.save_slot(uuid, int, text), cortex.release_slot(uuid), cortex.suggest(uuid, text),
  cortex.decide_suggestion(uuid, boolean),
  hippocampus.can_manage_type(uuid), hippocampus.propose_type(text, text, uuid), hippocampus.approve_type(uuid),
  hippocampus.save_attribute(uuid, jsonb),
  senses.add_connection(text, text, text, text, text), senses.set_connection_status(uuid, text),
  senses.bind_region(uuid, text, text, uuid, text), senses.unbind_region(uuid),
  brainstem.change_setting(text, jsonb, text)
  to engram_web;

grant select (id, type, name, email, status) on barrier.principal to engram_web;
create policy web_people on barrier.principal for select to engram_web
  using ((select barrier.me()) is not null and type = 'user');
create policy web_apps on barrier.principal for select to engram_web
  using (type <> 'user' and (select barrier.is_admin('connection_admin', 'system_admin', 'security_officer')));

grant select on barrier.role, barrier.principal_role, barrier."grant", barrier.approval, barrier.audit_log to engram_web;
create policy web_roles on barrier.role for select to engram_web
  using (id in (select barrier.my_roles()) or (kind = 'group' and ((select barrier.is_admin('access_admin'))
    or exists (select cortex.my_regions('manage')))));
create policy web_role_members on barrier.principal_role for select to engram_web
  using (principal_id = (select barrier.me()) or (select barrier.is_admin('access_admin', 'security_officer', 'auditor')));
create policy web_grants on barrier."grant" for select to engram_web
  using (principal_id = (select barrier.me()) or region_id in (select cortex.my_regions('manage'))
    or (select barrier.is_admin('access_admin', 'security_officer', 'auditor')));
create policy web_approvals on barrier.approval for select to engram_web
  using (requested_by_id = (select barrier.me()) or barrier.can_decide(approval));
create policy web_audit on barrier.audit_log for select to engram_web
  using ((select barrier.is_admin('security_officer', 'auditor')));

grant select on cortex.region, cortex.topic, cortex.schema, cortex.slot, cortex.slot_trace, cortex.slot_memory,
  cortex.review_item to engram_web;
create policy web_regions on cortex.region for select to engram_web
  using (id in (select cortex.my_regions('read')) or (select barrier.is_admin('access_admin', 'connection_admin'))
    or exists (select from barrier.approval a where a.region_id = region.id and a.needs = 'person'
      and a.needs_person_id = (select barrier.me()) and a.status = 'open'));
create policy web_schemas on cortex.schema for select to engram_web
  using ((region_id in (select cortex.my_regions('read')) or id in (select cortex.my_granted_schemas()))
    and cortex.schema_has_visible_part(id));
create policy web_topics on cortex.topic for select to engram_web
  using (exists (select from cortex.schema k where k.topic_id = topic.id));
create policy web_slots on cortex.slot for select to engram_web
  using (audience_id in (select barrier.my_audiences()) and (id in (select cortex.my_granted_slots())
    or schema_id in (select k.id from cortex.schema k where k.region_id in (select cortex.my_regions('read')))));
create policy web_slot_traces on cortex.slot_trace for select to engram_web
  using (audience_id in (select barrier.my_audiences()) and slot_id in (select id from cortex.slot));
create policy web_slot_memories on cortex.slot_memory for select to engram_web
  using (slot_id in (select id from cortex.slot) and memory_id in (select id from hippocampus.memory));
create policy web_reviews on cortex.review_item for select to engram_web
  using ((suggested_by_id = (select barrier.me()) or cortex.can_slot(slot_id, 'edit'))
    and (memory_id is null or memory_id in (select id from hippocampus.memory)));

grant select on senses.connection, senses.connection_space, senses.region_binding, senses.dropped to engram_web;
create policy web_connections on senses.connection for select to engram_web
  using ((select barrier.is_admin('connection_admin', 'system_admin', 'security_officer')));
create policy web_spaces on senses.connection_space for select to engram_web
  using ((select barrier.is_admin('connection_admin')) or opted_in_by_id = (select barrier.me()));
create policy web_bindings on senses.region_binding for select to engram_web
  using ((select barrier.is_admin('connection_admin')) or region_id in (select cortex.my_regions('manage')));
create policy web_dropped on senses.dropped for select to engram_web
  using ((select barrier.is_admin('connection_admin', 'system_admin')));

grant select on senses.stimulus, hippocampus.percept, hippocampus.synapse, hippocampus.memory, hippocampus.memory_trace,
  hippocampus.entity, hippocampus.entity_alias, hippocampus.entity_type, hippocampus.attribute to engram_web;
create policy web_stimuli on senses.stimulus for select to engram_web
  using (status not in ('deleted', 'replaced') and audience_id in (select barrier.my_audiences())
    and scope_id in (select cortex.my_scopes()));
create policy web_percepts on hippocampus.percept for select to engram_web
  using (status = 'active' and exists (select from senses.stimulus s where s.id = percept.stimulus_id));
create policy web_memories on hippocampus.memory for select to engram_web
  using (audience_id in (select barrier.my_audiences()) and scope_id in (select cortex.my_scopes()));
create policy web_memory_traces on hippocampus.memory_trace for select to engram_web
  using (audience_id in (select barrier.my_audiences()) and exists (select from hippocampus.memory m where m.id = memory_trace.memory_id));
create policy web_synapses on hippocampus.synapse for select to engram_web
  using (exists (select from hippocampus.memory m where m.id = synapse.memory_id)
    and exists (select from hippocampus.percept p where p.id = synapse.percept_id));
create policy web_entities on hippocampus.entity for select to engram_web
  using (exists (select from hippocampus.memory m where m.entity_id = entity.id)
    or exists (select from hippocampus.memory m where m.value_entity_id = entity.id));
create index on hippocampus.memory (value_entity_id) where value_entity_id is not null;
create policy web_aliases on hippocampus.entity_alias for select to engram_web
  using (exists (select from hippocampus.entity e where e.id = entity_alias.entity_id));
create policy web_types on hippocampus.entity_type for select to engram_web using ((select barrier.me()) is not null);
create policy web_attributes on hippocampus.attribute for select to engram_web
  using (region_id is null and (select barrier.me()) is not null or region_id in (select cortex.my_regions('read')));

grant select, insert, update, delete on recall.chat, recall.chat_message to engram_web;
create policy web_chats on recall.chat to engram_web
  using (principal_id = (select barrier.me())) with check (principal_id = (select barrier.me()));
create policy web_chat_messages on recall.chat_message to engram_web
  using (chat_id in (select id from recall.chat)) with check (chat_id in (select id from recall.chat));

grant select on brainstem.setting, brainstem.measure, brainstem.heartbeat, brainstem.security_event, brainstem.ai_call to engram_web;
create policy web_settings on brainstem.setting for select to engram_web using (true);
create policy web_measures on brainstem.measure for select to engram_web
  using ((select barrier.is_admin('system_admin')) or region_id in (select cortex.my_regions('manage')));
create policy web_heartbeats on brainstem.heartbeat for select to engram_web using (true);
create policy web_security on brainstem.security_event for select to engram_web
  using ((select barrier.is_admin('security_officer')));
create policy web_ai_calls on brainstem.ai_call for select to engram_web
  using ((select barrier.is_admin('system_admin')) or region_id in (select cortex.my_regions('manage')));
grant select, update (read_at) on brainstem.notification to engram_web;
create policy web_notifications on brainstem.notification to engram_web
  using (principal_id = (select barrier.me())) with check (principal_id = (select barrier.me()));

------------------------------------------------------------------------------- the company directory

grant execute on function barrier.sync_person(text, text, text, boolean), barrier.sync_group(text, text, uuid[]),
  barrier.remove_group(text), barrier.audit(text, text, uuid, text, uuid) to engram_directory;
grant select (id, name, email, external_ref, status, type) on barrier.principal to engram_directory;
create policy directory_people on barrier.principal for select to engram_directory using (type = 'user');
grant select on barrier.role, barrier.principal_role to engram_directory;
create policy directory_groups on barrier.role for select to engram_directory using (kind = 'group');
create policy directory_members on barrier.principal_role for select to engram_directory
  using (role_id in (select id from barrier.role));

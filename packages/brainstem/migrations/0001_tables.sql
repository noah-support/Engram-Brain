-- The tables of the six modules. Each module has its own database schema.
-- Rules and rights follow in the next migrations.

create extension if not exists vector;

create schema brainstem;
create schema barrier;
create schema cortex;       -- association cortex
create schema senses;
create schema hippocampus;
create schema recall;

-- Database users. The install script gives them a password.
do $$
declare r text;
begin
  foreach r in array array['engram_web', 'engram_intake', 'engram_orchestrator', 'engram_directory'] loop
    if not exists (select from pg_roles where rolname = r) then
      execute format('create role %I nologin nosuperuser nobypassrls', r);
    end if;
  end loop;
end $$;

-- Large tables are split by month. Their id is a uuid of version 7, which starts with the time.
-- Splitting on the id keeps references to these tables simple.
create function brainstem.uuid_floor(t timestamptz) returns uuid
language sql immutable strict as $$
  select (lpad(to_hex((extract(epoch from t) * 1000)::bigint), 12, '0') || repeat('0', 20))::uuid
$$;

create function brainstem.ensure_partitions(months_ahead int default 12) returns int
language plpgsql security definer set search_path = '' as $$
declare
  parent regclass;
  m timestamptz;
  part text;
  made int := 0;
begin
  foreach parent in array array[
    'senses.stimulus', 'hippocampus.percept', 'brainstem.event', 'barrier.audit_log']::regclass[] loop
    for i in 0..months_ahead loop
      m := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
      m := ((m at time zone 'utc') + make_interval(months => i)) at time zone 'utc';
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

------------------------------------------------------------------------------- barrier: who may do what

create table barrier.principal (
  id uuid primary key default uuidv7(),
  type text not null check (type in ('user', 'agent', 'app', 'orchestrator')),
  name text not null,
  email text,
  -- The ID in the company directory, and the ID the company login uses. They can differ.
  external_ref text unique,
  login_ref text unique,
  status text not null default 'active' check (status in ('active', 'disabled')),
  preferences jsonb not null default '{}',
  owner_id uuid references barrier.principal,
  purpose text,
  acts_for text check (acts_for in ('itself', 'person')),
  can_submit boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  -- A22: an agent of the company has an owner, a purpose and an end date.
  constraint agent_is_complete check (
    type <> 'agent' or (owner_id is not null and purpose is not null and expires_at is not null and acts_for is not null))
);
create unique index principal_email on barrier.principal (lower(email)) where type = 'user';

create table barrier.role (
  id uuid primary key default uuidv7(),
  name text not null,
  -- everyone: all employees. group: from the company directory. space: members of a channel or folder.
  -- person: one person. The others are the five admin roles.
  kind text not null check (kind in ('everyone', 'group', 'space', 'person',
    'system_admin', 'access_admin', 'connection_admin', 'security_officer', 'auditor')),
  directory_group_id text unique
);
create unique index role_single on barrier.role (kind) where kind not in ('group', 'space', 'person');

create table barrier.principal_role (
  principal_id uuid not null references barrier.principal on delete cascade,
  role_id uuid not null references barrier.role on delete cascade,
  primary key (principal_id, role_id)
);
create index on barrier.principal_role (role_id);

create table barrier.audience (id uuid primary key default uuidv7(), name text not null);
create table barrier.audience_role (
  audience_id uuid not null references barrier.audience on delete cascade,
  role_id uuid not null references barrier.role on delete cascade,
  primary key (audience_id, role_id)
);
create index on barrier.audience_role (role_id);

create table barrier.session (
  id uuid primary key default uuidv7(),
  principal_id uuid not null references barrier.principal on delete cascade,
  token_hash bytea not null unique,
  method text not null check (method in ('oidc', 'saml', 'emergency')),
  -- Admin pages need a recent second factor.
  strong_until timestamptz,
  device text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index on barrier.session (principal_id);

create table barrier.agent_session (
  id uuid primary key default uuidv7(),
  agent_id uuid not null references barrier.principal,
  acts_for_id uuid references barrier.principal,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create table barrier.setup_code (
  code_hash bytea primary key,
  purpose text not null check (purpose in ('first_admin', 'emergency')),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table barrier.approval (
  id uuid primary key default uuidv7(),
  action text not null check (action in ('access_request', 'grant_access', 'assign_owner', 'accept_ownership',
    'make_admin', 'change_setting', 'connect_app', 'bind_region', 'export', 'bulk_undo', 'open_audit')),
  target_table text not null,
  target_id uuid,
  region_id uuid,
  payload jsonb not null default '{}',
  reason text,
  -- Who may decide: the owner of the region, one named person, or someone with this admin role.
  needs text not null check (needs in ('region_owner', 'person',
    'system_admin', 'access_admin', 'connection_admin', 'security_officer')),
  needs_person_id uuid references barrier.principal,
  requested_by_id uuid not null references barrier.principal,
  approved_by_id uuid references barrier.principal,
  status text not null default 'open' check (status in ('open', 'approved', 'refused', 'expired')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  expires_at timestamptz not null,
  -- A18: nobody approves their own request.
  constraint not_your_own check (approved_by_id is distinct from requested_by_id or approved_by_id is null)
);
create index on barrier.approval (status, needs);

create table barrier.allowed_tool (
  id uuid primary key default uuidv7(),
  name text not null unique,
  is_allowed boolean not null default false,
  changed_by_id uuid references barrier.principal,
  changed_at timestamptz not null default now()
);

create table barrier.audit_log (
  id uuid not null default uuidv7(),
  principal_id uuid,
  session_id uuid,
  action text not null,
  target_table text,
  target_id uuid,
  reason text,
  trace_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  -- Sixteen chains, so that readers do not wait for each other.
  chain smallint not null,
  chain_no bigint not null,
  previous_hash bytea not null,
  hash bytea not null,
  primary key (id)
) partition by range (id);
create index on barrier.audit_log (principal_id, created_at);
create index on barrier.audit_log (target_id);
create table barrier.audit_head (chain smallint primary key, chain_no bigint not null, hash bytea not null);
insert into barrier.audit_head select g, 0, '\x00' from generate_series(0, 15) g;

------------------------------------------------------------------------------- association cortex

create table cortex.region (
  id uuid primary key default uuidv7(),
  parent_id uuid references cortex.region,
  name text not null check (length(trim(name)) between 1 and 80),
  owner_id uuid references barrier.principal,
  deputy_id uuid references barrier.principal,
  -- An owner has no rights before accepting.
  owner_accepted_at timestamptz,
  is_sensitive boolean not null default false,
  created_at timestamptz not null default now(),
  check (parent_id is distinct from id),
  check (owner_id is distinct from deputy_id or owner_id is null)
);
create unique index region_name on cortex.region (parent_id, lower(name)) nulls not distinct;

-- A reusable set of regions, as an audience is a reusable set of roles.
create table cortex.region_scope (id uuid primary key default uuidv7(), fingerprint text not null unique);
create table cortex.region_scope_region (
  scope_id uuid not null references cortex.region_scope on delete cascade,
  region_id uuid not null references cortex.region,
  primary key (scope_id, region_id)
);
create index on cortex.region_scope_region (region_id);

create table barrier."grant" (
  id uuid primary key default uuidv7(),
  principal_id uuid references barrier.principal on delete cascade,
  role_id uuid references barrier.role on delete cascade,
  permission text not null check (permission in ('read', 'edit', 'approve', 'manage')),
  region_id uuid references cortex.region on delete cascade,
  schema_id uuid,
  slot_id uuid,
  approved_by_id uuid not null references barrier.principal,
  confirmed_at timestamptz not null default now(),
  expires_at timestamptz,
  constraint one_receiver check (num_nonnulls(principal_id, role_id) = 1),
  constraint one_target check (num_nonnulls(region_id, schema_id, slot_id) = 1),
  unique nulls not distinct (principal_id, role_id, permission, region_id, schema_id, slot_id)
);

create table cortex.topic (
  id uuid primary key default uuidv7(),
  region_id uuid not null references cortex.region,
  name text not null,
  definition text not null default '',
  is_locked boolean not null default false,
  created_by_id uuid not null references barrier.principal
);
create unique index topic_name on cortex.topic (region_id, lower(name));

create table cortex.schema (
  id uuid primary key default uuidv7(),
  region_id uuid not null references cortex.region,
  topic_id uuid references cortex.topic on delete set null,
  name text not null check (length(trim(name)) between 1 and 160),
  use_when text not null default '',
  applies_to text,
  owner_id uuid not null references barrier.principal,
  created_by_id uuid not null references barrier.principal,
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now()
);
create unique index schema_name on cortex.schema (region_id, lower(name)) where status = 'active';

create table cortex.slot (
  id uuid primary key default uuidv7(),
  schema_id uuid not null references cortex.schema,
  slot_type text not null check (slot_type in ('knowledge', 'skill', 'rule', 'case', 'people', 'goal', 'vocabulary')),
  name text not null,
  content_md text not null default '',
  version int not null default 1,
  audience_id uuid not null references barrier.audience,
  locked_by_id uuid references barrier.principal,
  locked_at timestamptz,
  update_pending boolean not null default false,
  skill_approved_version int,
  review_by date,
  changed_at timestamptz not null default now(),
  check ((locked_by_id is null) = (locked_at is null))
);
create index on cortex.slot (schema_id);

alter table barrier."grant" add foreign key (schema_id) references cortex.schema on delete cascade;
alter table barrier."grant" add foreign key (slot_id) references cortex.slot on delete cascade;
alter table barrier.approval add foreign key (region_id) references cortex.region;

create table cortex.slot_trace (
  slot_id uuid not null references cortex.slot,
  version int not null,
  content_md text not null,
  audience_id uuid not null references barrier.audience,
  changed_by_id uuid not null references barrier.principal,
  stimulus_id uuid,
  created_at timestamptz not null default now(),
  primary key (slot_id, version)
);

------------------------------------------------------------------------------- senses: what comes in

create table senses.connection (
  id uuid primary key default uuidv7(),
  principal_id uuid not null references barrier.principal,
  system text not null,
  mode text not null check (mode in ('push', 'pull')),
  -- An app stays off until a second admin approves it.
  status text not null default 'off' check (status in ('active', 'paused', 'off', 'failing')),
  secret_ref text,
  sync_cursor text,
  last_read_at timestamptz,
  owner_id uuid not null references barrier.principal,
  legal_confirmed_by_id uuid references barrier.principal,
  created_at timestamptz not null default now()
);

create table senses.connection_space (
  id uuid primary key default uuidv7(),
  connection_id uuid not null references senses.connection on delete cascade,
  name text not null,
  external_ref text not null,
  is_private boolean not null default false,
  opted_in_by_id uuid references barrier.principal,
  audience_id uuid references barrier.audience,
  access_checked_at timestamptz,
  status text not null default 'off' check (status in ('active', 'off')),
  unique (connection_id, external_ref)
);

-- Which part of an external system belongs to which regions. No row means: not read.
create table senses.region_binding (
  id uuid primary key default uuidv7(),
  connection_id uuid not null references senses.connection on delete cascade,
  part text not null check (part in ('connection', 'space', 'route', 'record_type', 'field')),
  -- The channel, the route, the record type, or "record type.field".
  selector text not null default '',
  region_id uuid not null references cortex.region,
  approved_by_id uuid not null references barrier.principal,
  approved_at timestamptz not null default now(),
  unique (connection_id, part, selector, region_id)
);

create table senses.stimulus (
  id uuid not null default uuidv7(),
  principal_id uuid not null,
  -- Who wrote it, when that is someone else than who sent it: "person:<id>" or "slack:U123".
  author_ref text,
  connection_id uuid,
  space_id uuid,
  session_id uuid,
  kind text not null check (kind in ('raw', 'manual_edit', 'agent_output')),
  record_type text not null,
  external_ref text not null,
  source_version text not null,
  context_ref text,
  url text,
  content_hash bytea not null,
  content_ref text not null,
  audience_id uuid not null,
  scope_id uuid not null,
  source_rank text not null check (source_rank in ('person', 'system', 'document', 'meeting', 'message', 'unverified')),
  origin text not null check (origin in ('inside', 'known_contact', 'outsider')),
  changed_by_type text not null check (changed_by_type in ('person', 'agent', 'app')),
  is_echo boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'processed', 'rejected', 'failed', 'replaced', 'deleted')),
  error text,
  trace_id uuid not null,
  format_version int not null default 1,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  last_verified_at timestamptz,
  delete_after timestamptz,
  hold_until timestamptz,
  primary key (id),
  -- T14: a change by an agent never gets the rank of a system.
  constraint agent_is_unverified check (changed_by_type <> 'agent' or source_rank = 'unverified')
) partition by range (id);
create index on senses.stimulus (space_id, occurred_at);
create index on senses.stimulus (connection_id, external_ref);
create index on senses.stimulus (trace_id);

-- The same version of the same item comes in only once, also across months.
create table senses.stimulus_key (
  connection_id uuid not null,
  external_ref text not null,
  source_version text not null,
  stimulus_id uuid not null,
  primary key (connection_id, external_ref, source_version)
);

-- Noise is not stored. Only the count is kept.
create table senses.dropped (
  connection_id uuid not null references senses.connection on delete cascade,
  day date not null,
  reason text not null,
  amount bigint not null default 0,
  primary key (connection_id, day, reason)
);

------------------------------------------------------------------------------- hippocampus: facts and evidence

create table hippocampus.entity_type (
  id uuid primary key default uuidv7(),
  name text not null,
  definition text not null,
  owner_id uuid references barrier.principal,
  status text not null default 'proposed' check (status in ('proposed', 'active', 'merged')),
  keep_state text not null default 'needs_attention' check (keep_state in ('needs_attention', 'while_open')),
  merged_into_id uuid references hippocampus.entity_type
);
create unique index entity_type_name on hippocampus.entity_type (lower(name));

create table hippocampus.entity (
  id uuid primary key default uuidv7(),
  entity_type_id uuid not null references hippocampus.entity_type,
  name text not null,
  -- Set when the right type is still waiting for approval.
  proposed_type_id uuid references hippocampus.entity_type,
  merged_into_id uuid references hippocampus.entity,
  created_at timestamptz not null default now()
);
create index on hippocampus.entity (lower(name));

create table hippocampus.entity_alias (
  id uuid primary key default uuidv7(),
  entity_id uuid not null references hippocampus.entity on delete cascade,
  connection_id uuid references senses.connection,
  value text not null,
  url text
);
-- One outside ID belongs to one entity. A plain name can belong to several.
create unique index alias_outside_id on hippocampus.entity_alias (connection_id, value) where connection_id is not null;
create unique index alias_name on hippocampus.entity_alias (entity_id, lower(value)) where connection_id is null;
create index on hippocampus.entity_alias (lower(value));

create table hippocampus.attribute (
  id uuid primary key default uuidv7(),
  name text not null,
  definition text not null,
  kind text not null check (kind in ('record', 'practice', 'policy')),
  entity_type_id uuid not null references hippocampus.entity_type,
  value_type text not null check (value_type in ('text', 'number', 'amount', 'date', 'yes_no', 'entity')),
  target_type_id uuid references hippocampus.entity_type,
  inverse_name text,
  single_value boolean not null default true,
  keep_level text not null default 'pointer' check (keep_level in ('full', 'state', 'pointer')),
  home_connection_id uuid references senses.connection,
  region_id uuid references cortex.region,
  owner_id uuid references barrier.principal,
  is_sensitive boolean not null default false,
  merged_into_id uuid references hippocampus.attribute,
  constraint relation_has_target check ((value_type = 'entity') = (target_type_id is not null))
);
create unique index attribute_name on hippocampus.attribute (region_id, entity_type_id, lower(name)) nulls not distinct;

create table hippocampus.trust_rule (
  id uuid primary key default uuidv7(),
  connection_id uuid not null references senses.connection on delete cascade,
  record_type text not null,
  source_rank text not null check (source_rank in ('system', 'document', 'meeting', 'message', 'unverified')),
  owner_id uuid not null references barrier.principal,
  unique (connection_id, record_type)
);

create table hippocampus.percept (
  id uuid not null default uuidv7(),
  stimulus_id uuid not null,
  content text not null,
  quote text not null check (length(quote) > 0),
  quote_start int,
  -- What the AI read, kept as it was judged at the time.
  reading jsonb not null,
  observed_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'waiting', 'withdrawn')),
  waiting_for text,
  model_version text not null,
  prompt_version text not null,
  created_at timestamptz not null default now(),
  primary key (id),
  check ((status = 'waiting') = (waiting_for is not null))
) partition by range (id);
create index on hippocampus.percept (stimulus_id);
create index on hippocampus.percept (status) where status = 'waiting';

create table hippocampus.memory (
  id uuid primary key default uuidv7(),
  number bigint generated always as identity unique,
  content text not null,
  entity_id uuid not null references hippocampus.entity,
  attribute_id uuid not null references hippocampus.attribute,
  value text,
  value_entity_id uuid references hippocampus.entity,
  status text not null default 'proposed' check (status in ('proposed', 'confirmed', 'disputed', 'retired')),
  strength real not null default 0,
  confidence real not null default 0,
  valid_from timestamptz,
  valid_to timestamptz,
  audience_id uuid not null references barrier.audience,
  scope_id uuid not null references cortex.region_scope,
  region_id uuid references cortex.region,
  warnings text[] not null default '{}',
  decided_by_id uuid references barrier.principal,
  counts_from timestamptz,
  embedding halfvec(1024),
  embedding_model text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  check (warnings <@ array['messages_only', 'disputed', 'contradicted_by_people', 'differs_from_official',
    'few_people', 'source_not_checked', 'update_pending', 'from_outside'])
);
create index memory_question on hippocampus.memory (entity_id, attribute_id, audience_id, scope_id);
create index on hippocampus.memory (audience_id);
create index on hippocampus.memory (scope_id);

create table hippocampus.memory_trace (
  memory_id uuid not null references hippocampus.memory,
  version int not null,
  content text not null,
  status text not null,
  audience_id uuid not null,
  stimulus_id uuid,
  created_at timestamptz not null default now(),
  primary key (memory_id, version)
);

create table hippocampus.synapse (
  percept_id uuid not null references hippocampus.percept,
  memory_id uuid not null references hippocampus.memory,
  stance text not null check (stance in ('supports', 'contradicts', 'supersedes')),
  weight real not null default 1,
  model_version text not null,
  prompt_version text not null,
  created_at timestamptz not null default now(),
  primary key (percept_id, memory_id)
);
create index on hippocampus.synapse (memory_id);

create table senses.agent_read (
  stimulus_id uuid not null,
  memory_id uuid not null references hippocampus.memory,
  primary key (stimulus_id, memory_id)
);

create table cortex.slot_memory (
  slot_id uuid not null references cortex.slot,
  memory_id uuid not null references hippocampus.memory,
  position int not null,
  primary key (slot_id, memory_id, position)
);
create index on cortex.slot_memory (memory_id);

create table cortex.review_item (
  id uuid primary key default uuidv7(),
  stimulus_id uuid,
  slot_id uuid references cortex.slot,
  memory_id uuid references hippocampus.memory,
  base_version int,
  reason text not null check (reason in ('close_call', 'locked_slot', 'decision_challenged',
    'contradicted_by_people', 'differs_from_official', 'suggestion')),
  proposed_content text,
  suggested_by_id uuid references barrier.principal,
  approver_id uuid references barrier.principal,
  status text not null default 'open' check (status in ('open', 'accepted', 'rejected', 'replaced')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
-- R1: a conflict creates one review item.
create unique index one_open_review on cortex.review_item (memory_id, reason) where status = 'open' and memory_id is not null;

------------------------------------------------------------------------------- recall: chats

create table recall.chat (
  id uuid primary key default uuidv7(),
  principal_id uuid not null references barrier.principal on delete cascade,
  title text not null,
  last_used_at timestamptz not null default now()
);
create table recall.chat_message (
  id uuid primary key default uuidv7(),
  chat_id uuid not null references recall.chat on delete cascade,
  role text not null check (role in ('person', 'orchestrator')),
  text text not null,
  memory_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

------------------------------------------------------------------------------- brainstem: settings, events and figures

create table brainstem.setting (
  key text primary key,
  value jsonb not null,
  -- A change of weights, thresholds or trust needs a second admin.
  needs_second boolean not null default false,
  changed_by_id uuid references barrier.principal,
  changed_at timestamptz not null default now()
);

create table brainstem.event (
  id uuid not null default uuidv7(),
  name text not null,
  format_version int not null default 1,
  trace_id uuid not null,
  subject_id uuid,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  primary key (id)
) partition by range (id);
create index on brainstem.event (id) where dispatched_at is null;
create index on brainstem.event (trace_id);

create table brainstem.event_subscription (
  id uuid primary key default uuidv7(),
  agent_id uuid not null references barrier.principal on delete cascade,
  event_name text not null,
  filter jsonb,
  address text not null,
  secret_ref text not null,
  ends_at timestamptz not null
);

create table brainstem.measure (
  name text not null,
  region_id uuid references cortex.region on delete cascade,
  connection_id uuid references senses.connection on delete cascade,
  day date not null,
  value double precision not null,
  goal double precision,
  limit_value double precision,
  unique nulls not distinct (name, region_id, connection_id, day)
);

create table brainstem.notification (
  id uuid primary key default uuidv7(),
  principal_id uuid not null references barrier.principal on delete cascade,
  kind text not null,
  subject_id uuid,
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  read_at timestamptz
);
create index on brainstem.notification (principal_id, created_at desc);

create table brainstem.ai_call (
  id uuid primary key default uuidv7(),
  step text not null,
  model text not null,
  prompt_version text not null,
  stimulus_id uuid,
  region_id uuid,
  trace_id uuid,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  duration_ms int not null,
  outcome text not null check (outcome in ('ok', 'unsure', 'invalid', 'failed')),
  created_at timestamptz not null default now()
);
create index on brainstem.ai_call (created_at);

create table brainstem.security_event (
  id uuid primary key default uuidv7(),
  kind text not null,
  severity text not null default 'info' check (severity in ('info', 'low', 'medium', 'high')),
  principal_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table brainstem.heartbeat (name text primary key, at timestamptz not null, version text not null);

select brainstem.ensure_partitions();

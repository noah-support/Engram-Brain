-- From the first tests: OpenRouter, disconnecting a provider, finding people faster, and practice data.

insert into brainstem.setting (key, value, needs_second) values ('ai.provider.openrouter', 'null', true);

-- Practice data comes from a command on the server. There is no app behind it to keep up with.
alter table senses.connection drop constraint connection_mode_check;
alter table senses.connection add constraint connection_mode_check check (mode in ('push', 'pull', 'practice'));

create or replace function brainstem.change_setting(setting_key text, new_value jsonb, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare s brainstem.setting;
begin
  if not barrier.is_admin('system_admin') then perform barrier.refuse('Only an admin can do this'); end if;
  select * into s from brainstem.setting where key = setting_key;
  if s.key is null then raise exception 'Unknown setting' using errcode = 'EG400'; end if;
  -- Disconnecting an AI provider only stops text from going out, so nobody has to wait for a second person.
  if s.needs_second and not (setting_key like 'ai.provider.%' and new_value = 'null') then
    return barrier.ask_or_do('change_setting', 'setting', null, null,
      jsonb_build_object('key', setting_key, 'value', new_value), why, 'system_admin');
  end if;
  update brainstem.setting set value = new_value, changed_by_id = barrier.me(), changed_at = now() where key = setting_key;
  perform barrier.audit('change_setting', 'setting', null, setting_key);
  perform brainstem.emit('setting.changed', null, null);
  return 'done';
end $$;

-- Who set this, when, and the reason they gave.
create function brainstem.setting_story(setting_key text) returns table (changed_by text, changed_at timestamptz, reason text)
language sql stable security definer set search_path = '' as $$
  select p.name, s.changed_at, coalesce(
    (select a.reason from barrier.approval a where a.action = 'change_setting' and a.status = 'approved'
      and a.payload ->> 'key' = setting_key and a.payload -> 'value' = s.value order by a.id desc limit 1),
    -- A super admin acts without a request. The line in the log is from the same moment.
    (select l.reason from barrier.audit_log l where l.action = 'alone.change_setting' and l.principal_id = s.changed_by_id
      and l.created_at between s.changed_at and s.changed_at + interval '5 seconds' order by l.created_at limit 1))
  from brainstem.setting s left join barrier.principal p on p.id = s.changed_by_id
  where s.key = setting_key and barrier.is_admin('system_admin')
$$;

-- The people someone most likely means: names that start with the text first, and then owners and admins first.
create function barrier.likely_people(search text, leave_out uuid[], at_most int) returns table (id uuid, name text, email text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, p.email from barrier.principal p
  where barrier.me() is not null and p.type = 'user' and p.status = 'active' and p.id <> all (leave_out)
    and strpos(lower(p.name || ' ' || coalesce(p.email, '')), lower(trim(search))) > 0
  order by
    case when starts_with(lower(p.name), lower(trim(search))) then 0
      when strpos(lower(' ' || p.name), ' ' || lower(trim(search))) > 0 then 1
      when starts_with(lower(p.email), lower(trim(search))) then 2 else 3 end,
    not (exists (select from cortex.region r where r.owner_accepted_at is not null and p.id in (r.owner_id, r.deputy_id))
      or exists (select from barrier.principal_role pr join barrier.role r on r.id = pr.role_id
        where pr.principal_id = p.id and r.kind not in ('everyone', 'group', 'space', 'person'))),
    lower(p.name), p.id
  limit least(at_most, 20)
$$;

revoke execute on function brainstem.setting_story, barrier.likely_people from public;
grant execute on function brainstem.setting_story, barrier.likely_people to engram_web;

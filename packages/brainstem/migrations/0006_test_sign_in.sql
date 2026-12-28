-- Signing in with an address, a password and a code. Only meant for testing, until the company login is connected.

alter table barrier.session drop constraint session_method_check;
alter table barrier.session add constraint session_method_check check (method in ('oidc', 'saml', 'emergency', 'password'));

insert into brainstem.setting (key, value, needs_second) values ('mail', 'null', true);

create table barrier.password (
  email text primary key check (email = lower(email)),
  salt bytea not null,
  hash bytea not null,
  failed int not null default 0,
  locked_until timestamptz,
  changed_at timestamptz not null default now()
);
-- One try to sign in, between the password and the code. A new password waits here until the code is right.
create table barrier.sign_in_try (
  token_hash bytea primary key,
  email text not null check (email = lower(email)),
  name text,
  code_hash bytea not null,
  new_salt bytea,
  new_hash bytea,
  wrong int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz
);
create index on barrier.sign_in_try (email, created_at);
alter table barrier.password enable row level security;
alter table barrier.sign_in_try enable row level security;

-- Whether this address may use a password: it is on the list, or an admin added the person.
create function barrier.may_use_password(mail text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from brainstem.setting s where s.key = 'login' and s.value ->> 'kind' = 'password'
      and (s.value -> 'allowed' ? lower(mail) or s.value -> 'allowed' ? split_part(lower(mail), '@', 2)
        or exists (select from barrier.principal p where p.type = 'user' and lower(p.email) = lower(mail))))
    and not exists (select from barrier.principal p where p.type = 'user' and lower(p.email) = lower(mail) and p.status <> 'active')
$$;

create function barrier.password_salt(mail text) returns bytea
language sql stable security definer set search_path = '' as $$
  select salt from barrier.password where email = lower(mail)
$$;

-- No more than ten codes an hour for one address: nobody can fill a mailbox or keep on guessing.
create function barrier.too_many_tries(mail text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(7002, hashtext(lower(mail)));
  delete from barrier.sign_in_try where created_at < now() - interval '1 day';
  return (select count(*) >= 10 from barrier.sign_in_try where email = lower(mail) and created_at > now() - interval '1 hour');
end $$;

-- The password. "code" means: right, so the code can be sent. The stored hash never leaves the database.
create function barrier.check_password(mail text, given bytea, token bytea, code bytea) returns text
language plpgsql security definer set search_path = '' as $$
declare p barrier.password; person uuid;
begin
  if barrier.too_many_tries(mail) then return 'wait'; end if;
  select * into p from barrier.password where email = lower(mail) for update;
  if p.email is null or not barrier.may_use_password(mail) then return 'wrong'; end if;
  if p.locked_until > now() then return 'wait'; end if;
  if p.hash <> given then
    update barrier.password set failed = case when failed >= 9 then 0 else failed + 1 end,
      locked_until = case when failed >= 9 then now() + interval '15 minutes' end where email = p.email;
    select id into person from barrier.principal where type = 'user' and lower(email) = p.email;
    insert into brainstem.security_event (kind, severity, principal_id)
      values ('wrong_password', case when p.failed >= 9 then 'medium' else 'low' end, person);
    return 'wrong';
  end if;
  insert into barrier.sign_in_try (token_hash, email, code_hash) values (token, p.email, code);
  return 'code';
end $$;

-- A new account or a forgotten password. False when no code may be sent. The person hears no difference.
create function barrier.ask_password(mail text, full_name text, salt bytea, hash bytea, token bytea, code bytea) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.may_use_password(mail) or barrier.too_many_tries(mail) then return false; end if;
  insert into barrier.sign_in_try (token_hash, email, name, code_hash, new_salt, new_hash)
    values (token, lower(mail), nullif(trim(full_name), ''), code, salt, hash);
  return true;
end $$;

-- Whose code this is, once. Null when it is wrong, too old, used, or tried too often.
create function barrier.use_code(token bytea, code bytea) returns table (email text, name text)
language plpgsql security definer set search_path = '' as $$
declare t barrier.sign_in_try;
begin
  select * into t from barrier.sign_in_try x where x.token_hash = token for update;
  if t.token_hash is null or t.used_at is not null or t.expires_at < now() or t.wrong >= 5
    or not barrier.may_use_password(t.email) then return; end if;
  if t.code_hash <> code then
    update barrier.sign_in_try x set wrong = x.wrong + 1 where x.token_hash = token;
    return;
  end if;
  update barrier.sign_in_try x set used_at = now(), new_salt = null, new_hash = null where x.token_hash = token;
  if t.new_hash is not null then
    insert into barrier.password as w (email, salt, hash) values (t.email, t.new_salt, t.new_hash)
      on conflict on constraint password_pkey do update
      set salt = excluded.salt, hash = excluded.hash, failed = 0, locked_until = null, changed_at = now();
    -- Whoever knew the old password is out, and so are other tries that still wait.
    update barrier.session s set revoked_at = now() from barrier.principal p
      where p.id = s.principal_id and p.type = 'user' and lower(p.email) = t.email and s.revoked_at is null;
    update barrier.sign_in_try x set used_at = now() where x.email = t.email and x.used_at is null;
  else
    update barrier.password w set failed = 0, locked_until = null where w.email = t.email;
  end if;
  return query select t.email, t.name;
end $$;

-- Before there is an admin, the one-time code gives the right to choose the test sign-in.
create function barrier.setup_password(code bytea, allowed jsonb, mail jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not barrier.setup_code_valid(code) then perform barrier.refuse('This code is not valid'); end if;
  update brainstem.setting set value = jsonb_build_object('kind', 'password', 'allowed', allowed), changed_at = now() where key = 'login';
  update brainstem.setting set value = mail, changed_at = now() where key = 'mail';
  perform barrier.audit('setup_password', 'setting', null);
end $$;

grant execute on function barrier.password_salt(text), barrier.check_password(text, bytea, bytea, bytea),
  barrier.ask_password(text, text, bytea, bytea, bytea, bytea), barrier.use_code(bytea, bytea),
  barrier.setup_password(bytea, jsonb, jsonb) to engram_web;

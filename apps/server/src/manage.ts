// Commands for the person who runs the server. Used by the "mineness" command of the installation.
import { randomInt } from 'node:crypto';
import { text as input } from 'node:stream/consumers';
import {
  Allowed,
  discover,
  hash,
  hashCode,
  LoginSettings,
  MailSettings,
  mailer,
  newSignInCode,
  storePassword,
} from '@mineness/barrier';
import {
  Database,
  databaseUsers,
  FileKeyStore,
  loadConfig,
  migrate,
  setPasswords,
} from '@mineness/brainstem';
import pg from 'pg';
import { practice } from './practice.ts';

const config = loadConfig();
const owner = config.databaseUrl('engram_owner');
const [command, ...args] = process.argv.slice(2);

type Ask = (text: string, values?: unknown[]) => Promise<any[]>;
/** All of it, or nothing. */
async function together(work: (ask: Ask) => Promise<void>) {
  const db = new pg.Client({ connectionString: owner });
  await db.connect();
  try {
    await db.query('begin');
    await work(async (text, values = []) => (await db.query(text, values)).rows);
    await db.query('commit');
  } finally {
    // Ending the connection undoes what was not finished.
    await db.end();
  }
}
async function sql(text: string, values: unknown[] = []) {
  const db = new pg.Client({ connectionString: owner });
  await db.connect();
  try {
    return (await db.query(text, values)).rows;
  } finally {
    await db.end();
  }
}
/** Easy to read aloud: no letters or digits that look alike. */
const newCode = () => {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const part = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  return `${part()}-${part()}-${part()}`;
};

switch (command) {
  case 'migrate': {
    const ran = await migrate(owner, console.log);
    await setPasswords(
      owner,
      Object.fromEntries(databaseUsers.map((u) => [u, config.secret(`db_${u}`)])) as never,
    );
    console.log(ran ? `The database is up to date (${ran} changes).` : 'The database is up to date.');
    break;
  }
  case 'setup-code': {
    const [state] = await sql('select barrier.admin_count() as admins');
    if (state!.admins > 0) {
      console.error('There is already an admin. Ask an admin to add you.');
      process.exit(2);
    }
    const code = newCode();
    await sql(`delete from barrier.setup_code where purpose = 'first_admin' and used_at is null`);
    await sql(`insert into barrier.setup_code values ($1, 'first_admin', now() + interval '24 hours')`, [
      hash(code),
    ]);
    console.log(code);
    break;
  }
  case 'directory': {
    // Reads the key from standard input, so that it never ends up in the history of the shell.
    const [kind, ...rest] = args;
    const key = kind === 'scim' || kind === 'off' ? '' : (await input(process.stdin)).trim();
    const keys = new FileKeyStore(config.keyFolder, config.secret('master_key'));
    const value =
      kind === 'off'
        ? null
        : kind === 'scim'
          ? { kind }
          : kind === 'google' && rest[0] && key
            ? { kind, actAs: rest[0], secretRef: await keys.put(key) }
            : kind === 'microsoft' && rest[1] && key
              ? { kind, tenant: rest[0], clientId: rest[1], secretRef: await keys.put(key) }
              : undefined;
    if (value === undefined) {
      console.error(
        'Use: directory scim | off | google <admin address> < key.json | microsoft <tenant> <client id> < secret.txt',
      );
      process.exit(2);
    }
    await sql(
      `with s as (update brainstem.setting set value = $1, changed_at = now() where key = 'directory' returning key)
      select barrier.audit('server_directory', 'setting', null, $2) from s`,
      [JSON.stringify(value), kind],
    );
    console.log('Saved. The first sync starts within five minutes.');
    break;
  }
  case 'login': {
    // For when the company login changed and nobody can sign in. The rights of people stay as they are.
    const [issuer, clientId, ...domains] = args;
    const secret = (await input(process.stdin)).trim();
    if (!issuer || !clientId || !domains.length || !secret) {
      console.error('Use: login <address> <client id> <email domain...> < client-secret.txt');
      process.exit(2);
    }
    const keys = new FileKeyStore(config.keyFolder, config.secret('master_key'));
    await discover(issuer, clientId, secret);
    const value = LoginSettings.parse({ issuer, clientId, domains, secretRef: await keys.put(secret) });
    await sql(
      `with s as (update brainstem.setting set value = $1, changed_at = now() where key = 'login' returning key)
      select barrier.audit('server_login', 'setting', null) from s`,
      [JSON.stringify(value)],
    );
    // The new login can give people another ID. They are recognised once by their address again.
    // Passwords were only for testing, so they and everybody who came in with one are out.
    await sql(`with p as (delete from barrier.password), t as (delete from barrier.sign_in_try),
      s as (update barrier.session set revoked_at = now() where method = 'password' and revoked_at is null)
      update barrier.principal set login_ref = null where type = 'user'`);
    console.log('Saved. People can sign in with the new login.');
    break;
  }
  case 'test-login': {
    // Signing in with a password and a code, for testing. The company login no longer works after this.
    const allowed = Allowed.safeParse(args);
    if (!allowed.success) {
      console.error(allowed.error.issues[0]?.message);
      console.error('Use: test-login <address or domain...>');
      process.exit(2);
    }
    await sql(
      `with s as (update brainstem.setting set value = $1, changed_at = now() where key = 'login' returning key),
        x as (update barrier.session set revoked_at = now() where revoked_at is null),
        p as (update barrier.principal set login_ref = null where type = 'user')
      select barrier.audit('server_test_login', 'setting', null) from s`,
      [JSON.stringify({ kind: 'password', allowed: allowed.data })],
    );
    console.log('Saved. Everyone signs in again, with a password and a code. Only use this for testing.');
    break;
  }
  case 'test-people': {
    // Three invented people to test with. Only on an empty installation, so it never adds an admin to a real one.
    const [mailbox = 'test@example.com'] = args;
    const [box, domain] = mailbox.toLowerCase().split('@');
    const people = ['Ann', 'Bob', 'Eve'].map((name) => ({
      name: `${name} Test`,
      email: args.length ? `${box}+${name.toLowerCase()}@${domain}` : `${name.toLowerCase()}@${domain}`,
      password: newCode(),
    }));
    // You may add more people later: with your address any other plus address, and otherwise the whole domain.
    const allowed = Allowed.safeParse(args.length ? [mailbox, ...people.map((p) => p.email)] : [domain]);
    if (!allowed.success || args.length > 1 || box!.includes('+')) {
      console.error('Use: test-people [your own email address]');
      process.exit(2);
    }
    const stored = await Promise.all(people.map((p) => storePassword(p.password)));
    let empty = true;
    await together(async (ask) => {
      await ask('lock table barrier.principal in share row exclusive mode');
      const [state] = await ask(`select count(*)::int as n from barrier.principal where type = 'user'`);
      empty = state.n === 0;
      if (!empty) return;
      await ask(`update brainstem.setting set value = $1, changed_at = now() where key = 'login'`, [
        JSON.stringify({ kind: 'password', allowed: allowed.data }),
      ]);
      for (const [i, p] of people.entries()) {
        const [{ id }] = await ask(
          `insert into barrier.principal (type, name, email) values ('user', $1, $2) returning id`,
          [p.name, p.email],
        );
        await ask('insert into barrier.password (email, salt, hash) values ($1, $2, $3)', [
          p.email,
          stored[i]!.salt,
          stored[i]!.hash,
        ]);
        // Ann is the super admin. Bob is an admin who needs a second person. Eve has no rights at all.
        const kinds = [
          ['super_admin'],
          ['system_admin', 'access_admin', 'connection_admin', 'security_officer'],
          [],
        ][i]!;
        await ask(
          'insert into barrier.principal_role select $1, id from barrier.role where kind = any ($2)',
          [id, kinds],
        );
      }
      await ask('delete from barrier.setup_code where used_at is null');
      await ask(`select barrier.audit('server_test_people', 'principal', null)`);
    });
    if (!empty) {
      console.error('There are already people here. This only works on an empty installation.');
      process.exit(2);
    }
    for (const p of people) console.log(`${p.email}   ${p.password}`);
    console.log('\nWrite these passwords down: they are not shown again. Only use this for testing.');
    console.log(`Make the code for each sign-in with: ./mineness sign-in-code ${people[0]!.email}`);
    break;
  }
  case 'practice': {
    const db = new Database(owner, { max: 2 });
    try {
      // The mineness command asks the provider for the reason after a 4.
      process.exitCode = { done: 0, stopped: 2, refused: 4 }[await practice(db, args, console.log)];
    } finally {
      await db.close();
    }
    break;
  }
  case 'super-admin': {
    // For when the super admin has left, or was blocked.
    const [made] = await sql(
      `with x as (insert into barrier.principal_role
          select p.id, r.id from barrier.principal p, barrier.role r
          where p.type = 'user' and p.status = 'active' and lower(p.email) = lower($1) and r.kind = 'super_admin'
          on conflict (principal_id, role_id) do update set role_id = excluded.role_id returning principal_id)
        select barrier.audit('server_super_admin', 'principal', principal_id) from x`,
      [args[0] ?? ''],
    );
    if (!made) {
      console.error('Nobody with this address has an active account. Use: super-admin <email address>');
      process.exit(2);
    }
    console.log('Saved. This person is a super admin.');
    break;
  }
  case 'may-wipe': {
    // Only an installation that still uses the test sign-in, or that nobody set up, can be emptied.
    const [login] = await sql(
      `select value is null or value = 'null' or value ->> 'kind' = 'password' as test from brainstem.setting where key = 'login'`,
    );
    process.exit(login?.test ? 0 : 3);
    break;
  }
  case 'mail': {
    const [host, port, from, user = ''] = args;
    const s = MailSettings.safeParse({ host, port, from, user });
    if (!s.success) {
      console.error('Use: mail <server> <port> <from address> [user name] < password.txt');
      process.exit(2);
    }
    const password = user ? (await input(process.stdin)).trim() : '';
    await mailer(s.data, password)
      .check()
      .catch(() => {
        console.error('The mail server does not accept this. Nothing changed.');
        process.exit(1);
      });
    const keys = new FileKeyStore(config.keyFolder, config.secret('master_key'));
    await sql(
      `with s as (update brainstem.setting set value = $1, changed_at = now() where key = 'mail' returning key)
      select barrier.audit('server_mail', 'setting', null) from s`,
      [JSON.stringify({ ...s.data, secretRef: password ? await keys.put(password) : undefined })],
    );
    console.log('Saved. Codes now go by mail.');
    break;
  }
  case 'sign-in-code': {
    // For when there is no mail server. Only the hash of a code is stored, so this makes a new one.
    const [email = ''] = args;
    const [open] = await sql(
      `select token_hash from barrier.sign_in_try where email = lower($1) and used_at is null and wrong < 5
        and expires_at > now() order by created_at desc limit 1`,
      [email],
    );
    if (!open) {
      const [state] = await sql('select barrier.may_use_password($1) as may', [email]);
      console.error(
        state!.may
          ? 'Nobody waits for a code with this address. Is it spelled the same as in the browser? Fill in the address and password there first. A code works for 10 minutes and once.'
          : 'This address may not sign in, so no code was made. An admin adds the person first, under People and access, People. Then fill in the address in the browser again.',
      );
      process.exit(2);
    }
    const code = newSignInCode();
    await sql(
      `with t as (update barrier.sign_in_try set code_hash = $2 where token_hash = $1 returning token_hash)
      select barrier.audit('server_sign_in_code', 'sign_in_try', null) from t`,
      [open.token_hash, hashCode(open.token_hash, code)],
    );
    console.log(code);
    break;
  }
  case 'counts': {
    // Used to compare a restored copy with the original.
    const tables = [
      'barrier.principal',
      'barrier.audit_log',
      'cortex.region',
      'cortex.schema',
      'cortex.slot',
      'cortex.slot_trace',
      'senses.stimulus',
      'hippocampus.memory',
    ];
    for (const t of tables) console.log(t, (await sql(`select count(*)::int as n from ${t}`))[0]!.n);
    const problems = await sql('select * from barrier.audit_check()');
    console.log('audit problems', problems.length);
    break;
  }
  default:
    console.error(
      'Use: migrate | setup-code | login | test-login | test-people | practice | super-admin | may-wipe | mail | sign-in-code | directory | counts',
    );
    process.exit(2);
}

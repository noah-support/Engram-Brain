// Commands for the person who runs the server. Used by the "engram" command of the installation.
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { discover, hash, LoginSettings } from '@engram/barrier';
import { databaseUsers, FileKeyStore, loadConfig, migrate, setPasswords } from '@engram/brainstem';
import pg from 'pg';

const config = loadConfig();
const owner = config.databaseUrl('engram_owner');
const [command, ...args] = process.argv.slice(2);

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
    const key = kind === 'scim' || kind === 'off' ? '' : (await readFile('/dev/stdin', 'utf8')).trim();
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
    const secret = (await readFile('/dev/stdin', 'utf8')).trim();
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
    await sql(`update barrier.principal set login_ref = null where type = 'user'`);
    console.log('Saved. People can sign in with the new login.');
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
    console.error('Use: migrate | setup-code | login | directory | counts');
    process.exit(2);
}

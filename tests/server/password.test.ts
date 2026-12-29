import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mailer } from '../../packages/barrier/src/index.ts';
import { companyLogin } from '../support/company-login.ts';
import { passwords } from '../support/db.ts';
import { setupCode, testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
type Browser = ReturnType<typeof s.browser>;
let ann: Browser;
beforeAll(async () => {
  s = await testServer();
});
afterAll(() => s.stop());

const post = async (b: Browser, path: string, body: unknown) => {
  const r = await b.go('POST', path, body);
  return { status: r.status, body: (await r.json()) as any };
};
/** The code in the last mail to someone. Waits a moment, because a mail for a new account goes on its own. */
async function codeFor(email: string) {
  await expect.poll(() => s.mails.some((m) => m.to === email)).toBe(true);
  const i = s.mails.findLastIndex((m) => m.to === email);
  return s.mails.splice(i, 1)[0]!.text.match(/\d{6}/)![0];
}
const secret = 'a-long-test-password';
async function join_(email: string, password = secret, more = {}) {
  const b = s.browser();
  expect((await post(b, '/auth/password/new', { email, name: 'New Person', password })).status).toBe(200);
  const done = await post(b, '/auth/password/code', { code: await codeFor(email), ...more });
  return { b, done };
}
const wrongOf = (code: string) => (code === '000000' ? '000001' : '000000');

/** Runs commands the way the "mineness" script does. */
const run =
  (database: string, folder: string) =>
  (args: string[], input = '') => {
    const child = spawn(process.execPath, ['apps/server/src/manage.ts', ...args], {
      env: {
        ...process.env,
        ENGRAM_DB_HOST: process.env.TEST_DATABASE_HOST ?? '127.0.0.1:55432',
        ENGRAM_DB_NAME: database,
        ENGRAM_STORE: folder,
        ENGRAM_SECRET_DB_ENGRAM_OWNER: 'dev',
        ENGRAM_SECRET_DB_ENGRAM_WEB: passwords.engram_web,
        ENGRAM_SECRET_MASTER_KEY: 'a-master-key-for-tests-only-123456789',
      },
    });
    child.stdin.end(input);
    let out = '';
    for (const from of [child.stdout, child.stderr])
      from.on('data', (d) => {
        out += d;
      });
    return new Promise<{ code: number | null; out: string }>((done) =>
      child.on('close', (code) => done({ code, out })),
    );
  };

test('while the company login is used, passwords are off', async () => {
  const b = s.browser();
  expect((await post(b, '/auth/password', { email: 'ann@example.com', password: secret })).status).toBe(400);
  const fresh = { email: 'ann@example.com', name: 'x', password: secret };
  expect((await post(b, '/auth/password/new', fresh)).status).toBe(400);
  expect(s.mails).toEqual([]);
});

test('the setup needs the one-time code, and refuses a domain that everybody can use', async () => {
  const b = s.browser();
  const allowed = ['example.com', 'guest@elsewhere.com'];
  expect((await b.api('POST', '/setup/password', { code: 'wrong-code-9999', allowed })).status).toBe(400);
  for (const bad of [['gmail.com'], ['not a domain'], []])
    expect((await b.api('POST', '/setup/password', { code: setupCode, allowed: bad })).status).toBe(400);
  expect((await b.api('POST', '/setup/password', { code: setupCode, allowed })).status).toBe(200);
  expect(await b.get('/setup')).toMatchObject({ login: true, password: true, needsAdmin: true });
});

test('the first person needs the one-time code of the server and the code of the mail', async () => {
  const wrong = await join_('ann@example.com', secret, { setup: 'wrong-code-9999' });
  expect(wrong.done.status).toBe(403);
  const right = await join_('ann@example.com', secret, { setup: setupCode });
  expect(right.done).toMatchObject({ status: 200, body: { to: '/welcome' } });
  ann = right.b;
  const me = await ann.get('/me');
  expect(me).toMatchObject({ strong: true, test_sign_in: true });
  expect(me.admin).toContain('access_admin');
  expect((await join_('bob@example.com', secret, { setup: setupCode })).done.status).toBe(403);
});

describe('signing in', () => {
  test('takes the password and then the code, and counts as a fresh sign-in', async () => {
    const b = s.browser();
    expect((await post(b, '/auth/password', { email: 'Ann@Example.com', password: secret })).status).toBe(
      200,
    );
    expect((await b.api('GET', '/me')).status).toBe(401);
    const code = await codeFor('ann@example.com');
    const done = await post(b, '/auth/password/code', { code, back: '/facts' });
    expect(done.body.to).toBe('/facts');
    expect((await b.api('GET', '/admin/settings')).status).toBe(200);
    // Every code works once.
    expect((await post(b, '/auth/password/code', { code })).status).toBe(400);
  });
  test('never sends people to another site afterwards', async () => {
    expect((await join_('ivy@example.com', secret, { back: '//evil.example' })).done.body.to).toBe('/');
  });
  test('a code is of no use in another browser, and stops after five wrong ones', async () => {
    const [a, thief] = [s.browser(), s.browser()];
    await post(a, '/auth/password', { email: 'ann@example.com', password: secret });
    const code = await codeFor('ann@example.com');
    expect((await post(thief, '/auth/password/code', { code })).status).toBe(400);
    await post(thief, '/auth/password/new', { email: 'thief@example.com', name: 'x', password: secret });
    expect((await post(thief, '/auth/password/code', { code })).status).toBe(400);
    for (let i = 0; i < 5; i++) await post(a, '/auth/password/code', { code: wrongOf(code) });
    expect((await post(a, '/auth/password/code', { code })).status).toBe(400);
  });
  test('a code stops working after ten minutes', async () => {
    const b = s.browser();
    await post(b, '/auth/password', { email: 'ann@example.com', password: secret });
    const code = await codeFor('ann@example.com');
    await s.data.owner.query(`update barrier.sign_in_try set expires_at = now() where used_at is null`);
    expect((await post(b, '/auth/password/code', { code })).status).toBe(400);
  });
  test('an unknown address and a wrong password get the same answer', async () => {
    const [a, b] = await Promise.all(
      ['ann@example.com', 'nobody@example.com'].map((email) =>
        post(s.browser(), '/auth/password', { email, password: 'not-the-password' }),
      ),
    );
    expect(a).toEqual(b);
    expect(a!.status).toBe(400);
    expect(s.mails.filter((m) => m.to !== 'thief@example.com')).toEqual([]);
  });
  test('someone who is not on the list hears no difference, but gets no code', async () => {
    const b = s.browser();
    const fresh = { email: 'eve@elsewhere.com', name: 'Eve', password: secret };
    expect(await post(b, '/auth/password/new', fresh)).toMatchObject({ status: 200, body: { ok: true } });
    await new Promise((r) => setTimeout(r, 100));
    expect(s.mails.some((m) => m.to === 'eve@elsewhere.com')).toBe(false);
    expect((await join_('guest@elsewhere.com')).done.status).toBe(200);
  });
  test('someone whom an admin added can come in from any domain', async () => {
    expect((await ann.api('POST', '/admin/people', { email: 'fred@partner.com', name: 'Fred' })).status).toBe(
      201,
    );
    const { b } = await join_('fred@partner.com');
    expect(await b.get('/me')).toMatchObject({ name: 'Fred', admin: [] });
  });
  test('a blocked person cannot come back with a new password', async () => {
    await join_('gus@example.com');
    await s.data.owner.query(
      `update barrier.principal set status = 'disabled' where email = 'gus@example.com'`,
    );
    const b = s.browser();
    expect((await post(b, '/auth/password', { email: 'gus@example.com', password: secret })).status).toBe(
      400,
    );
    await post(b, '/auth/password/new', { email: 'gus@example.com', name: 'x', password: secret });
    await new Promise((r) => setTimeout(r, 100));
    expect(s.mails.some((m) => m.to === 'gus@example.com')).toBe(false);
  });
  test('ten wrong passwords close the account for a while, also for the right one', async () => {
    await join_('hal@example.com');
    const attempt = (password: string) =>
      post(s.browser(), '/auth/password', { email: 'hal@example.com', password });
    for (let i = 0; i < 10; i++) expect((await attempt('wrong')).status).toBe(400);
    expect((await attempt(secret)).body.error).toMatch(/Too many/);
    expect(
      await s.data.one(`select count(*) from brainstem.security_event where kind = 'wrong_password'
        and severity = 'medium'`),
    ).toBe(1);
  });
  test('nobody can fill a mailbox with codes', async () => {
    const body = { email: 'mia@example.com', name: 'x', password: secret };
    for (let i = 0; i < 12; i++) await post(s.browser(), '/auth/password/new', body);
    await new Promise((r) => setTimeout(r, 200));
    expect(s.mails.filter((m) => m.to === 'mia@example.com')).toHaveLength(10);
  });
});

test('a forgotten password: the old one and old sessions stop, but only after the code', async () => {
  const { b: old } = await join_('kim@example.com');
  const next = 'another-long-password';
  const b = s.browser();
  await post(b, '/auth/password/new', { email: 'kim@example.com', name: '', password: next });
  // Asking alone changes nothing: anyone can ask.
  expect((await old.api('GET', '/me')).status).toBe(200);
  const code = await codeFor('kim@example.com');
  expect((await post(b, '/auth/password/code', { code })).status).toBe(200);
  expect((await old.api('GET', '/me')).status).toBe(401);
  const attempt = (password: string) =>
    post(s.browser(), '/auth/password', { email: 'kim@example.com', password });
  expect((await attempt(secret)).status).toBe(400);
  expect((await attempt(next)).status).toBe(200);
});

test('the web server cannot read a password or a code, and a short password is refused', async () => {
  for (const table of ['barrier.password', 'barrier.sign_in_try'])
    await expect(s.db.as({}, (tx) => tx.rows(`select * from ${table}`))).rejects.toThrow(/permission denied/);
  const stored = JSON.stringify((await s.data.owner.query('select * from barrier.password')).rows);
  expect(stored).not.toContain(secret);
  const short = { email: 'lea@example.com', name: 'x', password: 'short' };
  expect((await post(s.browser(), '/auth/password/new', short)).body.error).toMatch(/12 characters/);
  for (const key of ['mail', 'login'])
    expect((await ann.api('PUT', `/admin/settings/${key}`, { value: {} })).status).toBe(400);
});

test('from the server: a code without mail, and the company login ends the test sign-in', async () => {
  const [folder, other] = await Promise.all([mkdtemp(join(tmpdir(), 'engram-test-')), companyLogin()]);
  const manage = run(s.data.name, folder);
  try {
    expect((await manage(['sign-in-code', 'nora@example.com'])).code).toBe(2);
    const b = s.browser();
    await post(b, '/auth/password/new', { email: 'nora@example.com', name: 'Nora', password: secret });
    const shown = await manage(['sign-in-code', 'Nora@example.com']);
    expect(shown.out).toMatch(/^\d{6}\n$/);
    expect((await post(b, '/auth/password/code', { code: shown.out.trim() })).status).toBe(200);
    expect(await b.get('/me')).toMatchObject({ name: 'Nora' });

    expect((await manage(['login', other.url, 'engram', 'example.com'], 'shh')).code).toBe(0);
    // With a company login it is no longer a test, so it can never be emptied by mistake.
    expect((await manage(['may-wipe'])).code).toBe(3);
    expect((await b.api('GET', '/me')).status).toBe(401);
    expect(await s.data.one('select count(*) from barrier.password')).toBe(0);
    expect((await post(b, '/auth/password', { email: 'nora@example.com', password: secret })).status).toBe(
      400,
    );

    expect((await manage(['test-login', 'gmail.com'])).code).toBe(2);
    expect((await manage(['test-login', 'example.com'])).code).toBe(0);
    expect(await b.get('/setup')).toMatchObject({ password: true });
    // The account is still the same person, with the same rights.
    const { b: again } = await join_('ann@example.com');
    expect((await again.get('/me')).admin).toContain('access_admin');
  } finally {
    await Promise.all([rm(folder, { recursive: true }), other.stop()]);
  }
});

test('mail goes out through a real connection, and never unencrypted to another machine', async () => {
  const heard: string[] = [];
  const server = createServer((socket) => {
    let inText = false;
    socket.write('220 test\r\n');
    socket.on('error', () => {});
    socket.on('data', (d) => {
      const lines = d.toString();
      heard.push(lines);
      if (inText) {
        if (lines.endsWith('\r\n.\r\n')) {
          inText = false;
          socket.write('250 ok\r\n');
        }
      } else if (/^DATA/.test(lines)) {
        inText = true;
        socket.write('354 go\r\n');
      } else if (/^QUIT/.test(lines)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
  const { port } = server.address() as { port: number };
  try {
    const s = { port, user: '', from: 'mineness@example.com' };
    const local = mailer({ ...s, host: '127.0.0.1' }, '');
    await local.check();
    await local.send('ann@example.com', 'Mineness: your code', 'Your code is 123456.');
    expect(heard.join('')).toMatch(/RCPT TO:<ann@example.com>[\s\S]*123456/);
    heard.length = 0;
    const far = mailer({ ...s, host: '0.0.0.0' }, '');
    await expect(far.send('ann@example.com', 'x', 'Your code is 654321.')).rejects.toThrow();
    expect(heard.join('')).not.toContain('654321');
  } finally {
    server.close();
  }
});

test('three invented people: a super admin, an admin and one without rights, but only while there is nobody', async () => {
  const [fresh, folder] = await Promise.all([testServer(), mkdtemp(join(tmpdir(), 'engram-people-'))]);
  const manage = run(fresh.data.name, folder);
  try {
    expect((await manage(['test-people', 'not an address'])).code).toBe(2);
    const made = await manage(['test-people', 'Me@example.com']);
    expect(made.code).toBe(0);
    const people = [...made.out.matchAll(/^(\S+@\S+) {3}(\S+)$/gm)].map((m) => [m[1]!, m[2]!] as const);
    expect(people.map(([email]) => email)).toEqual([
      'me+ann@example.com',
      'me+bob@example.com',
      'me+eve@example.com',
    ]);
    const admins: unknown[] = [];
    for (const [email, password] of people) {
      const b = fresh.browser();
      expect((await post(b, '/auth/password', { email, password })).status).toBe(200);
      const code = (await manage(['sign-in-code', email])).out.trim();
      expect((await post(b, '/auth/password/code', { code })).status).toBe(200);
      const me = await b.get('/me');
      admins.push([me.super, me.admin.length > 0]);
    }
    expect(admins).toEqual([
      [true, true],
      [false, true],
      [false, false],
    ]);
    // Another address of the same mailbox may be added later. Somebody else's may not, and the server says why.
    const tom = fresh.browser();
    const code = async (email: string) => {
      await post(tom, '/auth/password/new', { email, name: 'Tom', password: secret });
      return manage(['sign-in-code', email]);
    };
    expect((await code('me+tom@example.com')).out).toMatch(/^\d{6}\n$/);
    expect((await code('you@example.com')).out).toMatch(/may not sign in/);
    expect((await manage(['sign-in-code', 'me+nom@example.com'])).out).toMatch(/spelled/);
    expect((await manage(['may-wipe'])).code).toBe(0);
    expect((await manage(['super-admin', 'nobody@example.com'])).code).toBe(2);
    expect((await manage(['super-admin', 'me+bob@example.com'])).code).toBe(0);
    expect(await fresh.browser().get('/setup')).toMatchObject({ needsAdmin: false, password: true });
    expect((await fresh.browser().api('POST', '/setup/check', { code: setupCode })).body.valid).toBe(false);
    expect((await manage(['test-people'])).code).toBe(2);
    expect(await fresh.data.one(`select count(*) from barrier.principal where type = 'user'`)).toBe(3);
  } finally {
    await Promise.all([fresh.stop(), rm(folder, { recursive: true })]);
  }
});

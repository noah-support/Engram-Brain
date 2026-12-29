import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hash } from '../../packages/barrier/src/index.ts';
import { companyLogin } from '../support/company-login.ts';
import { passwords } from '../support/db.ts';
import { setupCode, testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
let other: Awaited<ReturnType<typeof companyLogin>>;
let folder: string;
beforeAll(async () => {
  [s, other, folder] = await Promise.all([
    testServer(),
    companyLogin(),
    mkdtemp(join(tmpdir(), 'engram-manage-')),
  ]);
});
afterAll(async () => {
  await Promise.all([s.stop(), other.stop(), rm(folder, { recursive: true })]);
});

/** Runs a command the way the "mineness" script does. */
function manage(args: string[], input = '') {
  const child = spawn(process.execPath, ['apps/server/src/manage.ts', ...args], {
    env: {
      ...process.env,
      ENGRAM_DB_HOST: process.env.TEST_DATABASE_HOST ?? '127.0.0.1:55432',
      ENGRAM_DB_NAME: s.data.name,
      ENGRAM_STORE: folder,
      ENGRAM_SECRET_DB_ENGRAM_OWNER: 'dev',
      ENGRAM_SECRET_DB_ENGRAM_WEB: passwords.engram_web,
      ENGRAM_SECRET_MASTER_KEY: 'a-master-key-for-tests-only-123456789',
    },
  });
  child.stdin.end(input);
  let out = '';
  child.stdout.on('data', (d) => {
    out += d;
  });
  child.stderr.on('data', (d) => {
    out += d;
  });
  return new Promise<{ code: number | null; out: string }>((done) =>
    child.on('close', (code) => done({ code, out })),
  );
}

test('a new one-time code is only possible while there is no admin', async () => {
  expect((await manage(['setup-code'])).out).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}\n$/);
  // The command replaces earlier codes, so the test server gets its own back.
  await s.data.owner.query(
    `insert into barrier.setup_code values ($1, 'first_admin', now() + interval '1 hour')`,
    [hash(setupCode)],
  );
  await s.install();
  expect(await manage(['setup-code'])).toMatchObject({ code: 2 });
});

test('the login can be replaced from the server, keeps the old one when it is wrong, and is in the audit log', async () => {
  const before = await s.data.one(`select value from brainstem.setting where key = 'login'`);
  const wrong = await manage(['login', 'http://127.0.0.1:1', 'engram', 'example.com'], 'new-secret');
  expect(wrong.code).not.toBe(0);
  expect(await s.data.one(`select value from brainstem.setting where key = 'login'`)).toEqual(before);

  const right = await manage(['login', other.url, 'engram-2', 'example.com'], 'new-secret');
  expect(right).toMatchObject({ code: 0 });
  expect(right.out).not.toContain('new-secret');
  const after = await s.data.one(`select value from brainstem.setting where key = 'login'`);
  expect(after).toMatchObject({ issuer: other.url, clientId: 'engram-2' });
  expect(JSON.stringify(after)).not.toContain('new-secret');
  expect(await s.data.one(`select count(*) from barrier.principal where login_ref is not null`)).toBe(0);
  expect(await s.data.one(`select count(*) from barrier.audit_log where action = 'server_login'`)).toBe(1);
});

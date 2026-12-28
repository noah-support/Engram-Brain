import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { setupCode, testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
let ann: ReturnType<typeof s.browser>;
beforeAll(async () => {
  s = await testServer();
});
afterAll(() => s.stop());
const problem = (r: Response) => new URL(r.headers.get('location')!, 'http://x').searchParams.get('problem');

test('before the setup nobody can sign in, and a wrong code does nothing', async () => {
  const b = s.browser();
  expect(await b.get('/setup')).toMatchObject({ login: false, needsAdmin: true });
  expect((await b.go('GET', '/auth/start')).status).toBe(400);
  expect((await b.api('POST', '/setup/check', { code: 'wrong-code-9999' })).body.valid).toBe(false);
  const wrong = {
    code: 'wrong-code-9999',
    issuer: s.company.url,
    clientId: 'a',
    clientSecret: 'b',
    domains: ['example.com'],
  };
  expect((await b.api('POST', '/setup/login', wrong)).status).toBe(400);
});

test('the first person becomes admin with the code, and the code is then used up', async () => {
  ann = await s.install();
  const me = await ann.get('/me');
  expect(me).toMatchObject({ name: 'ann', strong: true });
  expect(me.admin).toContain('access_admin');
  expect((await ann.api('POST', '/setup/check', { code: setupCode })).body.valid).toBe(false);
  expect(
    await s.data.one(`select value ->> 'clientSecret' from brainstem.setting where key = 'login'`),
  ).toBeNull();
});

describe('signing in', () => {
  test('works for someone of the company, without admin rights', async () => {
    const bob = s.browser();
    expect((await bob.signIn('bob')).headers.get('location')).toBe('/explore');
    expect(await bob.get('/me')).toMatchObject({ name: 'bob', admin: [], strong: false });
  });
  test('is refused for another company, an unconfirmed address and a blocked person', async () => {
    const b = s.browser();
    expect(problem(await b.signIn('eve', { claims: { email: 'eve@elsewhere.com' } }))).toMatch(
      /does not belong/,
    );
    expect(problem(await b.signIn('eve', { claims: { email_verified: false } }))).toMatch(/did not confirm/);
    await s.data.owner.query(
      `insert into barrier.principal (type, name, email, status) values ('user', 'gone', 'gone@example.com', 'disabled')`,
    );
    expect(problem(await b.signIn('gone'))).toMatch(/do not have an account/);
    expect((await b.api('GET', '/me')).status).toBe(401);
  });
  test('an address that moves to someone else does not open the old account', async () => {
    const other = s.browser();
    expect(problem(await other.signIn('bob', { claims: { sub: 'id-someone-new' } }))).toMatch(
      /do not have an account/,
    );
  });
  test('is refused with a stolen answer, a wrong state or a wrong nonce', async () => {
    const a = s.browser();
    const b = s.browser();
    const back = s.company.approve((await a.go('GET', '/auth/start')).headers.get('location')!, {
      sub: 'x',
      email: 'x@example.com',
    });
    expect(problem(await b.go('GET', back))).toMatch(/too long/);
    await b.go('GET', '/auth/start');
    expect(problem(await b.go('GET', back))).toMatch(/did not finish/);
    s.company.useNonce('other');
    expect(problem(await a.signIn('x'))).toMatch(/did not finish/);
    s.company.useNonce();
  });
  test('never sends people to another site afterwards', async () => {
    for (const back of ['https://evil.example', '//evil.example', '/\\evil.example']) {
      const b = s.browser();
      const start = await b.go('GET', `/auth/start?back=${encodeURIComponent(back)}`);
      const r = await b.go(
        'GET',
        s.company.approve(start.headers.get('location')!, {
          sub: 'id-bob',
          email: 'bob@example.com',
          name: 'bob',
        }),
      );
      expect(r.headers.get('location')).toBe('/');
    }
  });
  test('stops at once when someone is blocked or signs out', async () => {
    const b = s.browser();
    await b.signIn('fay');
    expect((await b.api('GET', '/me')).status).toBe(200);
    await s.data.owner.query(
      `update barrier.principal set status = 'disabled' where email = 'fay@example.com'`,
    );
    expect((await b.api('GET', '/me')).status).toBe(401);
    const c = s.browser();
    await c.signIn('gus');
    const old = new Map(c.jar);
    await c.api('POST', '/sign-out', {});
    for (const [k, v] of old) c.jar.set(k, v);
    expect((await c.api('GET', '/me')).status).toBe(401);
  });
});

describe('the admin part', () => {
  test('needs a fresh sign-in, also for an admin', async () => {
    const again = s.browser();
    await again.signIn('ann');
    expect((await again.api('GET', '/admin/settings')).body).toMatchObject({ strong: true });
    const start = await again.go('GET', '/auth/start?strong=1');
    expect(s.company.asked(start.headers.get('location')!)).toMatchObject({ prompt: 'login', max_age: '0' });
    await again.signIn('ann', { strong: true });
    expect((await again.api('GET', '/admin/settings')).status).toBe(200);
    expect(problem(await s.browser().signIn('ann', { strong: true, claims: { auth_time: 1000 } }))).toMatch(
      /did not finish/,
    );
  });
  test('a fresh sign-in does not make someone an admin', async () => {
    const bob = s.browser();
    await bob.signIn('bob', { strong: true });
    expect((await bob.api('GET', '/admin/settings')).body).toEqual([]);
    for (const [path, body] of [
      ['/admin/admins', { person: (await bob.get('/me')).id, kinds: ['access_admin'] }],
      ['/admin/pause', { stop: true }],
      [
        '/admin/connections',
        {
          system: 'slack',
          name: 'Slack',
          mode: 'push',
          secret: JSON.stringify({ botToken: 'xoxb-1', signingSecret: '12345678' }),
        },
      ],
      ['/regions', { name: 'Mine' }],
    ] as const)
      expect((await bob.api('POST', path, body)).status, path).toBe(403);
    expect((await bob.api('PUT', '/admin/settings/session.hours', { value: 900 })).status).toBe(403);
  });
});

test('a request from another site is refused', async () => {
  const headers = { origin: 'https://evil.example' };
  expect((await ann.go('POST', '/api/regions', { name: 'X' }, headers)).status).toBe(403);
  expect((await ann.go('POST', '/api/regions', { name: 'X' }, { 'content-type': 'text/plain' })).status).toBe(
    415,
  );
});

describe('SCIM', () => {
  const call = async (method: string, path: string, body?: unknown, key = 'scim-key') => {
    const r = await s.app.request(`http://localhost:8080/scim/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/scim+json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: r.status === 204 ? null : ((await r.json()) as any) };
  };
  test('needs its own key', async () => {
    expect((await call('GET', '/Users', undefined, 'wrong')).status).toBe(401);
  });
  test('adds, changes, groups and blocks people the way Microsoft and Okta do', async () => {
    const made = await call('POST', '/Users', {
      externalId: 'e1',
      userName: 'Hal@example.com',
      displayName: 'Hal',
      active: true,
    });
    expect(made).toMatchObject({ status: 201, body: { userName: 'hal@example.com', active: true } });
    expect((await call('POST', '/Users', { externalId: 'e1', userName: 'hal@example.com' })).status).toBe(
      409,
    );
    expect(
      (await call('GET', `/Users?filter=${encodeURIComponent('userName eq "HAL@example.com"')}`)).body
        .totalResults,
    ).toBe(1);
    const hal = made.body.id;
    const group = await call('POST', '/Groups', { externalId: 'g1', displayName: 'Sales', members: [] });
    const patch = (operations: unknown[]) => ({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: operations,
    });
    const added = await call(
      'PATCH',
      `/Groups/${group.body.id}`,
      patch([{ op: 'Add', path: 'members', value: [{ value: hal }] }]),
    );
    expect(added.body.members).toEqual([{ value: hal }]);
    const b = s.browser();
    await b.signIn('hal');
    expect((await b.get('/me')).groups).toEqual(['Sales']);
    const removed = await call(
      'PATCH',
      `/Groups/${group.body.id}`,
      patch([{ op: 'remove', path: `members[value eq "${hal}"]` }]),
    );
    expect(removed.body.members).toEqual([]);
    expect(
      (await call('PATCH', `/Users/${hal}`, patch([{ op: 'Replace', path: 'active', value: 'False' }]))).body
        .active,
    ).toBe(false);
    expect((await b.api('GET', '/me')).status).toBe(401);
  });
  test('cannot reach an admin role or a strange filter', async () => {
    const role = await s.data.one(`select id from barrier.role where kind = 'access_admin'`);
    expect((await call('DELETE', `/Groups/${role}`)).status).toBe(404);
    expect((await call('GET', `/Users?filter=${encodeURIComponent('userName sw "a"')}`)).status).toBe(400);
  });
});

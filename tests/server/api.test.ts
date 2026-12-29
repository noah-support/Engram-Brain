import { afterAll, beforeAll, expect, test } from 'vitest';
import { Database } from '../../packages/brainstem/src/index.ts';
import { mailNews } from '../../packages/recall/src/index.ts';
import { userUrl } from '../support/db.ts';
import { testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
type Browser = ReturnType<typeof s.browser>;
let ann: Browser, bob: Browser, cas: Browser, eve: Browser;
const ids: Record<string, string> = {};
const asked: { url: string; key: string | null }[] = [];

beforeAll(async () => {
  s = await testServer(undefined, async (url, init) => {
    asked.push({ url: String(url), key: new Headers(init?.headers).get('authorization') });
    const { model } = JSON.parse(String(init?.body));
    if (model === 'missing') return Response.json({ error: { message: 'no' } }, { status: 404 });
    const content = model === 'chatty' ? 'It is a cat!' : '{"animal":"cat","sure":true}';
    return Response.json({
      id: 'x',
      created: 1,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  ann = await s.install();
  [bob, cas, eve] = [s.browser(), s.browser(), s.browser()];
  await bob.signIn('bob', { strong: true });
  await cas.signIn('cas');
  await eve.signIn('eve');
  for (const [n, b] of Object.entries({ ann, bob, cas, eve })) ids[n] = (await b.get('/me')).id;
});
afterAll(() => s.stop());

test('from an empty company to a slot that someone edits', async () => {
  expect(
    (
      await ann.api('POST', '/admin/admins', {
        person: ids.bob,
        kinds: ['access_admin', 'system_admin', 'connection_admin'],
      })
    ).body.result,
  ).toBe('done');
  const region = (await ann.api('POST', '/regions', { name: 'Sales' })).body.id;
  expect((await ann.api('POST', `/regions/${region}/owner`, { owner: ids.cas })).body.result).toBe('done');
  const schema = (await cas.api('POST', '/schemas', { region, name: 'Pricing' })).body.id;
  const slot = (await cas.api('POST', `/schemas/${schema}/slots`, { type: 'knowledge', name: 'Knowledge' }))
    .body.id;
  expect(
    (await cas.api('PUT', `/slots/${slot}`, { baseVersion: 1, text: 'We charge 12.' })).body.version,
  ).toBe(2);
  expect((await cas.api('PUT', `/slots/${slot}`, { baseVersion: 1, text: 'We charge 13.' })).status).toBe(
    409,
  );
  expect((await cas.get(`/schemas/${schema}`)).slots[0]).toMatchObject({
    content_md: 'We charge 12.',
    locked_by: 'cas',
    can_edit: true,
  });

  // Someone without access gets the same answer as for something that does not exist.
  const hidden = await eve.api('GET', `/schemas/${schema}`);
  expect(hidden).toEqual(await eve.api('GET', `/schemas/${crypto.randomUUID()}`));
  expect(await eve.get('/explore')).toEqual({ regions: [], schemas: [] });
  expect(await eve.get(`/slots/${slot}/history`)).toEqual([]);

  expect(
    (await cas.api('POST', `/regions/${region}/access`, { person: ids.eve, permission: 'read' })).body.result,
  ).toBe('done');
  expect((await eve.get('/explore')).schemas).toHaveLength(1);
  expect((await eve.api('PUT', `/slots/${slot}`, { baseVersion: 2, text: 'x' })).status).toBe(403);
  const suggestion = (await eve.api('POST', `/slots/${slot}/suggestions`, { text: 'We charge 14.' })).body.id;
  expect((await cas.api('POST', `/suggestions/${suggestion}`, { accept: true })).status).toBe(200);
  expect((await eve.get(`/slots/${slot}/history`)).map((h: any) => h.version)).toEqual([3, 2, 1]);

  // The log shows that something was read. By whom needs a reason and a second person.
  const lines = await ann.get('/admin/audit');
  expect(lines.find((l: any) => l.action === 'read' && l.target_id === schema)).toMatchObject({ by: null });
  expect(lines.find((l: any) => l.action === 'create_schema')).toMatchObject({ by: 'cas' });
  await s.data.admin(ids.eve!, 'security_officer');
  await eve.signIn('eve', { strong: true });
  const look = () => eve.api('GET', `/admin/audit?person=${ids.cas}`);
  expect((await look()).status).toBe(403);
  expect((await eve.api('POST', '/admin/audit/people', { person: ids.cas, why: 'short' })).status).toBe(400);
  const ask = (
    await eve.api('POST', '/admin/audit/people', {
      person: ids.cas,
      why: 'Account may be stolen, see incident 12',
    })
  ).body.id;
  expect((await eve.api('POST', `/approvals/${ask}`, { approve: true })).status).toBe(403);
  expect((await bob.api('POST', `/approvals/${ask}`, { approve: true })).status).toBe(200);
  expect((await look()).body.some((l: any) => l.action === 'read' && l.by === 'cas')).toBe(true);
  await s.data.owner.query(
    'delete from barrier.principal_role where principal_id = $1 and role_id in (select id from barrier.role where kind = $2)',
    [ids.eve, 'security_officer'],
  );
  expect(await ann.get('/admin/audit/check')).toEqual([]);
  expect(await cas.get(`/dashboard?region=${region}`)).toMatchObject({
    schemas: 1,
    slots: 1,
    open_suggestions: 0,
  });
  expect((await cas.api('GET', '/dashboard')).status).toBe(403);
});

test('wrong input gives a clear answer and never a server error', async () => {
  const tries: [string, string, unknown?][] = [
    ['GET', '/schemas/1'],
    ['POST', '/regions', {}],
    ['POST', '/regions', { name: ' ' }],
    ['POST', '/regions', { name: 'sales' }],
    ['POST', '/schemas', { region: crypto.randomUUID(), name: 'x' }],
    ['PUT', `/slots/${crypto.randomUUID()}`, { baseVersion: 1, text: 'x' }],
    ['POST', '/regions', { name: 'x', parent: crypto.randomUUID() }],
    ['POST', '/attributes', { name: 'x' }],
    ['GET', '/nothing'],
  ];
  for (const [method, path, body] of tries) {
    const r = await ann.api(method, path, body);
    expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBeGreaterThanOrEqual(400);
    expect(r.status, `${method} ${path}`).toBeLessThan(500);
    expect(r.body.error).toBeTruthy();
  }
});

test('the key of an app never comes back and is not in the database', async () => {
  const made = await ann.api('POST', '/admin/connections', {
    system: 'slack',
    name: 'Slack',
    mode: 'push',
    secret: JSON.stringify({ botToken: 'xoxb-very-secret', signingSecret: 'another-secret' }),
  });
  expect(made.status).toBe(201);
  const ref = await s.data.one('select secret_ref from senses.connection');
  expect(ref).not.toContain('secret');
  expect(await s.keys.get(ref)).toContain('xoxb-very-secret');
  expect(JSON.stringify([await ann.get('/admin/connections'), await ann.get('/admin/settings')])).not.toMatch(
    /xoxb|secretRef/,
  );
});

test('a field for a person starts with the most likely people, and leaves out who cannot be chosen', async () => {
  const names = async (q: string) => (await cas.get(`/people/likely?${q}`)).map((p: any) => p.name);
  const all = await names('search=');
  expect(all.length).toBeLessThanOrEqual(5);
  expect(all.slice(0, 2)).toContain('ann');
  expect((await names('search=ca'))[0]).toBe('cas');
  expect(await names(`search=&except=${(await ann.get('/me')).id}`)).not.toContain('ann');
  expect((await s.browser().api('GET', '/people/likely')).status).toBe(401);
});

test('a mistake in the keys of an app shows at once', async () => {
  const send = (secret: string, system = 'slack') =>
    ann.api('POST', '/admin/connections', { system, name: 'Slack', mode: 'push', secret });
  for (const r of [
    await send('xoxb-1'),
    await send('{"botToken":"xoxp-1","signingSecret":"12345678"}'),
    await send('{}', 'nothing'),
  ])
    expect(r.status).toBe(400);
  const app = await ann.get('/admin/apps/slack');
  expect(app.events).toBe('http://localhost:8080/hooks/slack');
  expect(
    JSON.parse(app.manifest).oauth_config.scopes.bot.some((x: string) => /write|im:|mpim:/.test(x)),
  ).toBe(false);
  expect((await cas.api('GET', '/admin/apps/slack')).status).toBe(403);
});

test('an AI provider and a model both need a second admin, and the key never comes back', async () => {
  const key = 'invented-key-for-tests';
  const own = { key, url: 'http://10.0.0.5:8000/v1' };
  const approve = async (setting: string) => {
    const ask = (await ann.get('/approvals')).find((a: any) => a.payload?.key === setting);
    expect(JSON.stringify(ask)).not.toMatch(/invented-key|secretRef/);
    expect((await bob.api('POST', `/approvals/${ask.id}`, { approve: true })).status).toBe(403);
    expect((await ann.api('POST', `/approvals/${ask.id}`, { approve: true })).status).toBe(200);
    return ask.payload.value;
  };
  const work = (model: string, more = {}) =>
    bob.api('POST', '/admin/ai/work/read', {
      provider: 'own',
      model,
      price: { input: 0, output: 0 },
      ...more,
    });
  expect((await cas.api('POST', '/admin/ai/providers/own', own)).status).toBe(403);
  expect((await bob.api('POST', '/admin/ai/providers/openai', {})).status).toBe(400);
  expect((await bob.api('POST', '/admin/ai/providers/openai', own)).status).toBe(400);
  expect((await bob.api('POST', '/admin/ai/providers/other', own)).status).toBe(400);
  for (const name of ['ai.provider.own', 'ai.work.read'])
    expect((await bob.api('PUT', `/admin/settings/${name}`, { value: { secretRef: 'x' } })).status).toBe(400);

  expect((await bob.api('POST', '/admin/ai/providers/own', own)).body.result).toBe('waiting');
  // Nothing is sent to an address that only one admin wants.
  expect((await work('good')).body.error).toMatch(/Connect this provider/);
  expect(asked).toEqual([]);
  expect(await approve('ai.provider.own')).toEqual({ url: own.url });
  const { secretRef } = await s.data.one(`select value from brainstem.setting where key = 'ai.provider.own'`);
  expect(await s.keys.get(secretRef)).toBe(key);

  expect((await work('missing')).body.error).toMatch(/404/);
  expect((await work('chatty')).body.error).toMatch(/form/);
  expect((await work('good', { price: undefined })).body.error).toMatch(/price/);
  expect((await work('good')).body.result).toBe('waiting');
  expect(asked.at(-1)).toEqual({ url: `${own.url}/chat/completions`, key: `Bearer ${key}` });
  expect(await approve('ai.work.read')).toMatchObject({ provider: 'own', model: 'good' });
  expect(JSON.stringify(await ann.get('/admin/settings'))).not.toMatch(/invented-key|secretRef/);

  // A connected provider shows who connected it and a part of the key, only to a system admin.
  const seen = await bob.get('/admin/ai/providers/own');
  expect(seen).toMatchObject({ connected: true, url: own.url, key: 'invent…ests', changed_by: 'bob' });
  expect(JSON.stringify(seen)).not.toContain(key);
  expect((await cas.api('GET', '/admin/ai/providers/own')).status).toBe(403);
  expect((await cas.api('DELETE', '/admin/ai/providers/own')).status).toBe(403);
  // Connecting needs a second person. Disconnecting does not, and the key is gone.
  expect((await bob.api('DELETE', '/admin/ai/providers/own')).body.result).toBe('done');
  expect(await bob.get('/admin/ai/providers/own')).toEqual({ connected: false });
  await expect(s.keys.get(secretRef)).rejects.toThrow();
  const why = 'We have a contract with them';
  expect((await ann.api('POST', '/admin/ai/providers/openrouter', { key, why })).body.result).toBe('done');
  expect(await ann.get('/admin/ai/providers/openrouter')).toMatchObject({ changed_by: 'ann', reason: why });
});

test('facts: something hidden looks the same as something that does not exist', async () => {
  expect(await eve.get('/memories?search=nova')).toEqual([]);
  for (const path of ['/memories/', '/entities/'])
    expect((await eve.api('GET', path + crypto.randomUUID())).status).toBe(404);
  const none = crypto.randomUUID();
  expect((await eve.api('POST', `/memories/${none}/move`, { to: 'x' })).status).toBe(403);
  expect((await eve.api('POST', `/entities/${none}/merge`, { into: none })).status).toBe(403);
  expect((await eve.api('POST', `/entities/${none}/split`, {})).status).toBe(403);
  expect((await cas.api('POST', `/admin/connections/${none}/retry`, {})).status).toBe(403);
});

test('types: only the owner approves a new one', async () => {
  const t = (await bob.api('POST', '/types', { name: 'Vessel', definition: 'A ship', owner: ids.cas })).body
    .id;
  expect((await bob.api('POST', `/types/${t}/approve`, {})).status).toBe(403);
  expect((await cas.api('POST', `/types/${t}/approve`, {})).status).toBe(200);
  expect((await eve.get('/types')).find((x: any) => x.name === 'Vessel')).toMatchObject({
    status: 'active',
    can_manage: false,
  });
});

test('the status page works for everyone and gives nothing away', async () => {
  const r = await s.app.request('http://localhost:8080/api/status');
  const body = (await r.json()) as any;
  expect(body.parts.map((p: any) => p.name)).toEqual(['Portal', 'Database', 'Background work', 'Backup']);
});

test('news: who has to decide hears it, also by mail, and marking it as read works', async () => {
  const region = (await ann.api('POST', '/regions', { name: 'Support' })).body.id;
  expect((await bob.api('POST', `/regions/${region}/owner`, { owner: ids.bob })).body.result).toBe('waiting');
  expect(await bob.get('/region-requests')).toMatchObject([
    { region_id: region, action: 'assign_owner', person: 'bob', asked_by: 'bob', waits_for: ['ann'] },
  ]);
  const worker = new Database(userUrl('engram_orchestrator', s.data.name), { max: 2 });
  const mails: [string, string, string][] = [];
  const tell = async (send = async (...m: [string, string, string]) => void mails.push(m)) => {
    await worker.as({}, (tx) => tx.rows('select brainstem.notify_people()'));
    await mailNews(worker, { url: 'https://mineness.example.com', product: 'Mineness', send });
  };
  try {
    // Earlier tests made news as well.
    await s.data.owner.query('update brainstem.notification set emailed_at = now()');
    await tell(async () => {
      throw new Error('no connection');
    });
    await tell();
    const ask = mails.find(([to, subject]) => to === 'ann@example.com' && /decision/.test(subject))!;
    expect(ask[2]).toContain('https://mineness.example.com/people?tab=requests');
    expect(ask.join()).not.toMatch(/Support|bob/);
    const before = mails.length;
    await tell();
    expect(mails).toHaveLength(before);

    expect((await ann.get('/me')).to_decide).toBeGreaterThan(0);
    const id = (await ann.get('/approvals')).find((a: any) => a.can_decide && a.region_id === region).id;
    expect((await ann.api('POST', `/approvals/${id}`, { approve: true })).status).toBe(200);
    expect((await ann.get('/notifications')).find((n: any) => n.subject_id === id).read_at).toBeTruthy();
    await tell();
    expect((await bob.get('/notifications')).map((n: any) => n.kind)).toEqual(
      expect.arrayContaining(['approved', 'now_owner']),
    );
    expect((await bob.get('/me')).unread).toBeGreaterThan(0);
    expect((await bob.api('POST', '/notifications/read', {})).status).toBe(200);
    expect((await bob.get('/me')).unread).toBe(0);
    expect((await bob.get('/notifications')).every((n: any) => n.read_at)).toBe(true);
  } finally {
    await worker.close();
  }
});

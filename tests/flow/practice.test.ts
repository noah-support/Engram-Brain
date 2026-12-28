// The command with invented messages, from the terminal to what each person can find.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { practice } from '../../apps/server/src/practice.ts';
import { Database } from '../../packages/brainstem/src/index.ts';
import { type Model, Reader, Worker } from '../../packages/orchestrator/src/index.ts';
import { registry, syncAll } from '../../packages/senses/src/index.ts';
import { ownerUrl, userUrl } from '../support/db.ts';
import { testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
let owner: Database;
let db: Database;
let reading: NodeJS.Timeout;
let worker: Worker;
let ann: ReturnType<typeof s.browser>;
let bob: typeof ann;
let refuse = false;
const noCall = { model: 'x', inputTokens: 0, cachedTokens: 0, outputTokens: 0, cost: 0, ms: 1 };
const model: Model = {
  version: 'pretend',
  async ask(q, report) {
    if (refuse) {
      report({ ...noCall, step: q.work, outcome: 'failed' });
      throw Object.assign(new Error('x'), { name: 'ProviderError', status: 400, code: 'no_credit' });
    }
    const { message } = JSON.parse(q.input.replace(/^<data>|<\/data>$/g, ''));
    const m = message.match(
      /^(?:The go-live of project (Nova) is (\d\d) March 2027|We decided .+ project (Nova) .+)\.$/,
    );
    const fact = m && {
      quote: message,
      content: message,
      type: 'Project',
      name: 'Nova',
      attribute: m[1] ? 'Go-live date' : 'Decision',
      new_attribute: null,
      value: m[1] ? `2027-03-${m[2]}` : message,
      judges_a_person: false,
      sure: true,
    };
    return q.schema.parse(q.work === 'read' ? { facts: fact ? [fact] : [] } : { choice: 'new' });
  },
};
const run = async (...args: string[]) => {
  const lines: string[] = [];
  const result = await practice(owner, args, (l) => lines.push(l));
  return { ok: result === 'done', result, out: lines.join('\n') };
};
const facts = async (who: typeof ann) =>
  (await who.get('/memories?search=nova')).map((m: any) => m.content as string);

beforeAll(async () => {
  process.env.ENGRAM_PRACTICE_WAIT = '5';
  s = await testServer();
  owner = new Database(ownerUrl(s.data.name), { max: 2 });
  db = new Database(userUrl('engram_orchestrator', s.data.name), { max: 4 });
  ann = await s.install();
  bob = s.browser();
  await bob.signIn('bob');
  worker = new Worker({
    db,
    reader: new Reader({ db, model }),
    failed: (_, e) => {
      if (!refuse) throw e;
    },
  });
  reading = setInterval(() => void worker.step(), 100);
});
afterAll(async () => {
  clearInterval(reading);
  await worker.idle();
  await Promise.all([owner.close(), db.close()]);
  await s.stop();
});

test('practice messages behave like real ones, for access too', async () => {
  // Never next to a company login, because invented facts would mix with real ones.
  expect(await run('1')).toMatchObject({ ok: false, out: expect.stringMatching(/only works on a test/) });
  expect(await s.data.one('select count(*) from senses.connection')).toBe(0);
  await s.data.owner.query(
    `update brainstem.setting set value = '{"kind":"password","allowed":["example.com"]}' where key = 'login'`,
  );
  expect((await run('1')).out).toMatch(/no region called Projects/);
  expect(await s.data.one('select count(*) from senses.connection')).toBe(0);
  const region = (await ann.api('POST', '/regions', { name: 'Projects' })).body.id;
  await ann.api('POST', `/regions/${region}/owner`, { owner: (await bob.get('/me')).id, deputy: null });

  expect((await run('1')).out).toMatch(/The AI found: The go-live of project Nova is 14 March/);
  expect(await facts(bob)).toEqual(['The go-live of project Nova is 14 March 2027.']);
  expect(await facts(ann)).toEqual([]);
  expect((await run('2')).out).toMatch(/no fact/);
  await run('3');
  expect(await facts(bob)).toEqual(['The go-live of project Nova is 21 March 2027.']);

  // The owner of the region is not in the private channel, joins it, and leaves again.
  const secret = 'We decided to stop the pilot of project Nova in May.';
  expect((await run('5')).out).toMatch(/The AI found: We decided/);
  expect(await facts(bob)).not.toContain(secret);
  await run('6');
  const joined = await facts(bob);
  await run('6b');
  expect(await facts(bob)).not.toContain(secret);
  expect(joined).toContain(secret);

  expect((await run('7')).out).toMatch(/not linked/);
  await run('8');
  expect(await s.data.one(`select count(*) from senses.content where text like '%Test-1234%'`)).toBe(0);
  expect((await run('4b')).ok).toBe(false);
  expect((await run('say', '#project-nova', 'Nobody', 'x')).out).toMatch(/Nobody is called/);
  expect((await run('say', 'project-nova', 'bob', 'Hello', 'there')).out).toMatch(/bob posted/);
  expect((await run('delete')).ok).toBe(true);
  expect((await run('many', '3')).out).toMatch(/Sent 3/);

  // The worker does not look for an app that does not exist, and the messages stay.
  const failed: string[] = [];
  await syncAll({ db, keys: s.keys, connectors: registry([]) }, (id) => failed.push(id));
  expect(failed).toEqual([]);
  expect(await s.data.one('select status from senses.connection')).toBe('active');
  await s.data.owner.query('select senses.close_unchecked()');
  expect(await facts(bob)).toContain('The go-live of project Nova is 21 March 2027.');

  // A refusal is told at once. Without credit, a message is never given up.
  refuse = true;
  expect(await run('1')).toMatchObject({ result: 'refused', out: expect.stringMatching(/This is why/) });
  await worker.idle();
  expect(await s.data.one('select max(attempts) from senses.job')).toBe(0);
  refuse = false;
}, 30_000);

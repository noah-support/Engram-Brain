// Measures how well the AI reads the invented messages in tests/sets/reading.jsonl. This costs money: see --help.
// Give the key in ENGRAM_AI_KEY. Uses a database of its own.
import { readFileSync } from 'node:fs';
import { Database } from '../packages/brainstem/src/index.ts';
import {
  type Call,
  models,
  type Provider,
  Reader,
  WorkSettings,
} from '../packages/orchestrator/src/index.ts';
import { hideSecrets } from '../packages/senses/src/index.ts';
import { testDatabase, userUrl } from './support/db.ts';
import setup from './support/setup.ts';

const option = (name: string, standard = '') =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? standard;
const limit = Number(option('limit', '100'));
const maxUsd = Number(option('max-usd', '1'));
/** Such as anthropic:claude-haiku-5-5, or own:qwen3@0/0 with the price of a million tokens in and out. */
function target(text: string) {
  const [, provider, model, input, output] = text.match(/^([a-z]+):(.+?)(?:@([\d.]+)\/([\d.]+))?$/) ?? [];
  return WorkSettings.parse({
    provider,
    model,
    price: input && output ? { input: Number(input), output: Number(output) } : undefined,
  });
}
const small = target(option('read', 'anthropic:claude-haiku-5-5'));
const main = target(option('main', 'anthropic:claude-sonnet-5-6'));
const key = process.env.ENGRAM_AI_KEY;
if (process.argv.includes('--help') || !key) {
  console.log(`Usage: ENGRAM_AI_KEY=... node tests/evaluate.ts [--limit=100] [--max-usd=1]
  [--read=anthropic:claude-haiku-5-5] [--main=anthropic:claude-sonnet-5-6] [--url=https://.../v1]
Both models use the same key. Add the price for a model that Mineness does not know: --read=own:qwen3@0/0
Sends invented messages to the AI provider and compares the answers. Stops when the cost reaches the maximum.`);
  process.exit(key ? 0 : 1);
}
const lines = readFileSync(new URL('sets/reading.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
  .slice(0, limit);

await setup();
const data = await testDatabase();
const db = new Database(userUrl('engram_orchestrator', data.name));
const owner = await data.person('owner');
const region = await data.region('Test', owner);
const app = await data.one(`insert into barrier.principal (type, name) values ('app', 'Slack') returning id`);
const conn = await data.one(
  `insert into senses.connection (principal_id, system, mode, status, owner_id) values ($1, 'slack', 'push', 'active', $2) returning id`,
  [app, owner],
);
const people = [
  { ref: 'UIN', name: 'Inside Person', email: 'owner@example.com' },
  { ref: 'UOUT', name: 'Outside Person' },
];
await data.one(`select senses.sync_people($1, $2)`, [conn, JSON.stringify(people)]);
await data.one(
  `insert into senses.region_binding (connection_id, part, selector, region_id, approved_by_id) values ($1, 'space', 'C1', $2, $3) returning id`,
  [conn, region, owner],
);
await data.one(`select senses.sync_space($1, 'C1', 'test', false, null)`, [conn]);

let cost = 0;
const access = { apiKey: key, url: option('url') || undefined };
const model = models({
  work: { read: small, choose: main, judge: main },
  access: { [small.provider]: access, [main.provider]: access } as Partial<Record<Provider, typeof access>>,
});
const reader = new Reader({
  db,
  model: {
    version: model.version,
    ask(question, report) {
      if (cost >= maxUsd) throw new Error('The maximum cost is reached');
      return model.ask(question, (c: Call) => {
        cost += c.cost;
        report(c);
      });
    },
  },
});
const total = { expected: 0, found: 0, kept: 0, extra: 0, noise: 0, noiseKept: 0, failed: 0 };
const missed: string[] = [];
const overlap = (a: string, b: string) => a.includes(b) || b.includes(a);
async function one(line: any, i: number) {
  const ref = `C1:${i}`;
  await data.one(`select senses.receive($1)`, [
    JSON.stringify({
      connection_id: conn,
      record_type: 'message',
      external_ref: ref,
      version: '1',
      space: 'C1',
      context_ref: ref,
      url: `/x/${i}`,
      author: line.origin === 'inside' ? 'UIN' : 'UOUT',
      changed_by: 'person',
      occurred_at: '2027-01-15T10:00:00Z',
      text: hideSecrets(line.text).text,
      secrets: 0,
      rank: 'message',
      lane: 'batch',
    }),
  ]);
  const id = await data.one('select id from senses.stimulus where external_ref = $1', [ref]);
  try {
    await reader.read(id);
  } catch {
    total.failed++;
    return;
  }
  const { rows } = await data.owner.query('select quote from hippocampus.percept where stimulus_id = $1', [
    id,
  ]);
  total.expected += line.percepts.length;
  total.kept += rows.length;
  if (!line.percepts.length) {
    total.noise++;
    if (rows.length) total.noiseKept++;
  }
  for (const p of line.percepts)
    if (rows.some((r) => overlap(r.quote, p.quote))) total.found++;
    else missed.push(line.id);
  total.extra += rows.filter((r) => !line.percepts.some((p: any) => overlap(r.quote, p.quote))).length;
}
const queue = lines.map((l, i) => [l, i] as const);
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await one(...next);
  }),
);
const share = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'none');
console.log(`Messages             ${lines.length}, ${total.failed} without a usable answer
Facts found          ${total.found} of ${total.expected} (${share(total.found, total.expected)})
Facts that are right ${total.kept - total.extra} of ${total.kept} (${share(total.kept - total.extra, total.kept)}), by their quote
Noise kept           ${total.noiseKept} of ${total.noise}
Missed in            ${missed.join(', ') || 'nothing'}
Cost                 $${cost.toFixed(4)}`);
await db.close();
await data.stop();

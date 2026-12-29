// The first load test: invented messages from a company of 10,000 people, at 150 events a second.
// Run with: node tests/load.ts        It uses a database of its own and takes about a minute.
// Reading uses a pretend model that answers at once, so this measures Mineness and not the AI provider.
import { serve } from '@hono/node-server';
import { sign } from '../connectors/slack/src/examples.ts';
import { Database } from '../packages/brainstem/src/index.ts';
import { type Model, Reader, Worker } from '../packages/orchestrator/src/index.ts';
import { userUrl } from './support/db.ts';
import { testServer } from './support/server.ts';
import setup from './support/setup.ts';

const people = Number(process.env.PEOPLE ?? 10_000);
const memories = Number(process.env.MEMORIES ?? 200_000);
const perSecond = Number(process.env.RATE ?? 150);
const seconds = Number(process.env.SECONDS ?? 15);
const goals = { receive: 500, search: 1000 };

await setup();
const url = 'http://localhost:18098';
const s = await testServer(url);
const q = (sql: string, args: unknown[] = []) => s.data.owner.query(sql, args).then((r) => r.rows);
const one = (sql: string, args: unknown[] = []) => s.data.one(sql, args);
const web = serve({ fetch: s.app.fetch, port: 18098 });
const quantile = (list: number[], part: number) =>
  Math.round(list.toSorted((a, b) => a - b)[Math.floor(list.length * part)] ?? 0);
const say = (name: string, value: unknown) => console.log(`${name.padEnd(46)} ${value}`);

// A company with 60 regions and 1,000 channels, a tenth of them private.
const owner = await s.data.person('owner');
await q(
  `insert into barrier.principal (type, name, email) select 'user', 'Person ' || g, 'p' || g || '@example.com' from generate_series(1, $1::int) g`,
  [people],
);
await q(
  `insert into cortex.region (name, owner_id, owner_accepted_at) select 'Region ' || g, $1, now() from generate_series(1, 60) g`,
  [owner],
);
await q(
  `insert into barrier."grant" (principal_id, permission, region_id, approved_by_id)
  select p.id, 'read', r.id, $1 from (select id, row_number() over (order by id) n from barrier.principal where type = 'user') p
  join (select id, row_number() over (order by id) n from cortex.region) r on (p.n + r.n) % 12 = 0`,
  [owner],
);
const app = await one(`insert into barrier.principal (type, name) values ('app', 'Slack') returning id`);
const signingSecret = 'invented-signing-secret';
const conn = await one(
  `insert into senses.connection (principal_id, system, mode, status, secret_ref, owner_id, synced_at) values ($1, 'slack', 'push', 'active', $2, $3, now()) returning id`,
  [app, await s.keys.put(JSON.stringify({ botToken: 'xoxb-invented', signingSecret })), owner],
);
await q(
  `insert into senses.outside_person (connection_id, external_ref, name, principal_id)
  select $1, 'U' || row_number() over (order by id), name, id from barrier.principal where type = 'user'`,
  [conn],
);
await q(
  `insert into senses.region_binding (connection_id, part, selector, region_id, approved_by_id)
  select $1, 'space', 'C' || g, (select id from cortex.region order by id offset g % 60 limit 1), $2 from generate_series(1, 1000) g`,
  [conn, owner],
);
await q(
  `select senses.sync_space($1, 'C' || g, 'channel-' || g, g % 10 = 0, array(select 'U' || ((g * 37 + n) % $2) from generate_series(1, 30) n)) from generate_series(1, 1000) g`,
  [conn, people],
);
await q(`select senses.refresh_access($1)`, [conn]);
await q(`update senses.connection_space set catch_up_from = null`);

// What Mineness already knows.
await q(`alter table hippocampus.memory disable trigger user`);
await q(
  `insert into hippocampus.entity (entity_type_id, name) select (select id from hippocampus.entity_type where name = 'Project'), 'Project ' || g from generate_series(1, 20000) g`,
);
await q(
  `insert into hippocampus.memory (content, entity_id, attribute_id, value, audience_id, scope_id, single)
   select 'Project ' || e.n || ' goes live on day ' || g || ', said ' || (array['Nova', 'Orion', 'Lyra', 'Vega', 'Atlas'])[1 + g % 5] || ' team ' || g % 997,
     e.id, a.id, '2027-01-01', sp.audience_id, sp.scope_id, true
   from generate_series(1, $1::int) g
   join (select id, row_number() over (order by id) n from hippocampus.entity where name like 'Project %') e on e.n = 1 + g % 20000
   join (select x.audience_id, cortex.scope_for(array[b.region_id]) as scope_id, row_number() over (order by x.id) n
     from senses.connection_space x join senses.region_binding b on b.selector = x.external_ref) sp on sp.n = 1 + g % 1000
   cross join (select id from hippocampus.attribute where name = 'Go-live date') a`,
  [memories],
);
await q(`alter table hippocampus.memory enable trigger user`);
await q('vacuum analyze');
say('People, channels, memories', `${people}, 1000, ${memories}`);

// People who search while messages come in.
const readers = await q(`select id from barrier.principal where type = 'user' order by random() limit 200`);
const terms = ['Nova', 'Project 1234', 'Orion team 12', 'goes live', 'nothing at all', 'Vega day 4000'];
const searches: number[] = [];
let stop = false;
const search = async () => {
  for (let i = 0; !stop; i++) {
    const start = performance.now();
    await s.db.as({ principalId: readers[Math.floor(Math.random() * readers.length)]!.id }, (tx) =>
      tx.rows('select m.content from recall.find_memories($1) f join hippocampus.memory m on m.id = f', [
        terms[i % terms.length],
      ]),
    );
    searches.push(performance.now() - start);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const answers: number[] = [];
let wrong = 0;
let n = 0;
const send = async () => {
  const i = ++n;
  const c = 1 + (i % 1000);
  const body = JSON.stringify({
    type: 'event_callback',
    event: {
      type: 'message',
      channel: `C${c}`,
      channel_type: c % 10 ? 'channel' : 'group',
      user: `U${1 + (i % people)}`,
      ts: `${1_798_000_000 + i}.000100`,
      text: `Message ${i}: Load ${i % 3000} goes live 2027-05-0${1 + (i % 9)}`,
    },
  });
  const start = performance.now();
  const r = await fetch(`${url}/hooks/slack`, {
    method: 'POST',
    headers: sign(body, new Date(), signingSecret),
    body,
  }).catch(() => null);
  if (r?.status !== 200) wrong++;
  await r?.text();
  answers.push(performance.now() - start);
};
const looking = Promise.all([1, 2, 3, 4].map(search));
const sending: Promise<void>[] = [];
const begin = performance.now();
for (let tick = 0; tick < seconds * 10; tick++) {
  for (let i = 0; i < perSecond / 10; i++) sending.push(send());
  await new Promise((r) => setTimeout(r, begin + (tick + 1) * 100 - performance.now()));
}
await Promise.all(sending);
const took = (performance.now() - begin) / 1000;
stop = true;
await looking;
const saved = await one(`select count(*) from senses.stimulus`);
say('Events sent, per second', `${n}, ${Math.round(n / took)}`);
say('Refused or failed', wrong);
say('Saved', saved);
say(
  `Answer to Slack, middle and 99% (goal ${goals.receive} ms)`,
  `${quantile(answers, 0.5)} ms, ${quantile(answers, 0.99)} ms`,
);
say(
  `Search, middle and 95% (goal ${goals.search} ms)`,
  `${quantile(searches, 0.5)} ms, ${quantile(searches, 0.95)} ms, ${searches.length} searches`,
);

// How fast the queue empties when the AI answers at once.
const model: Model = {
  version: 'pretend',
  async ask(question, report) {
    report({
      step: question.work,
      model: 'pretend',
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      cost: 0,
      ms: 0,
      outcome: 'ok',
    });
    if (question.work === 'judge') {
      const known = JSON.parse(question.input.replace(/^<data>|<\/data>$/g, '')).known.length;
      return question.schema.parse({
        verdicts: Array.from({ length: known }, (_, i) => ({ number: i + 1, relation: 'supersedes' })),
      });
    }
    if (question.work === 'choose') return question.schema.parse({ choice: 'new' });
    const m = question.input.match(/(Load \d+) goes live (2027-05-0\d)/)!;
    return question.schema.parse({
      facts: [
        {
          quote: m[0],
          content: m[0],
          type: 'Project',
          name: m[1],
          attribute: 'Go-live date',
          new_attribute: null,
          value: m[2],
          judges_a_person: false,
          sure: true,
        },
      ],
    });
  },
};
await q(`update senses.job set run_after = now()`);
await q(`update brainstem.setting set value = '16' where key = 'lanes.at_once'`);
const db = new Database(userUrl('engram_orchestrator', s.data.name), { max: 10 });
let failed = 0;
const worker = new Worker({ db, reader: new Reader({ db, model }), failed: () => failed++ });
const started = performance.now();
const left = () => one(`select count(*) from senses.stimulus where status = 'pending'`);
while (performance.now() - started < 10_000) if (!(await worker.step()) && !Number(await left())) break;
await worker.idle();
const done = await one(`select count(*) from senses.stimulus where status = 'processed'`);
say('Read and saved per second, without AI time', Math.round(done / ((performance.now() - started) / 1000)));
say('Problems while reading', failed);
const leaks =
  await one(`select count(*) from hippocampus.synapse y join hippocampus.percept p on p.id = y.percept_id join senses.stimulus x on x.id = p.stimulus_id
  join hippocampus.memory m on m.id = y.memory_id where m.audience_id <> x.audience_id or m.scope_id <> x.scope_id`);
say('Memories with the wrong audience or regions', leaks);

await db.close();
web.close();
await s.stop();
const ok =
  !wrong &&
  saved === n &&
  !Number(leaks) &&
  !failed &&
  quantile(answers, 0.99) < goals.receive &&
  quantile(searches, 0.95) < goals.search;
console.log(ok ? 'PASSED' : 'FAILED');
process.exit(ok ? 0 : 1);

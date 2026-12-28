import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type TestDatabase, testDatabase } from '../support/db.ts';

let db: TestDatabase;
let ann: string, bob: string, cas: string, dee: string, eve: string;
let sales: string, belgium: string, hr: string, finance: string;
let schema: string, slot: string;
const refused = { code: 'EG403' };

beforeAll(async () => {
  db = await testDatabase();
  // ann and bob are admins, cas owns Sales, dee owns Finance, eve is an employee.
  [ann, bob, cas, dee, eve] = (await Promise.all(['ann', 'bob', 'cas', 'dee', 'eve'].map(db.person))) as any;
  await db.admin(ann);
  await db.admin(bob);
  sales = await db.region('Sales', cas);
  belgium = await db.region('Belgium', undefined, sales);
  hr = await db.region('HR', undefined, sales, true);
  finance = await db.region('Finance', dee);
  schema = (
    await db.as(cas, `select cortex.create_schema($1, 'Falcon takeover', 'when asked', null) id`, [sales])
  )[0]!.id;
  slot = (await db.as(cas, `select cortex.create_slot($1, 'knowledge', 'Knowledge') id`, [schema]))[0]!.id;
  await db.as(cas, `select cortex.save_slot($1, 1, 'The secret price is 12.')`, [slot]);
});
afterAll(() => db.stop());

const count = async (who: string | null, table: string) =>
  Number((await db.as(who, `select count(*) n from ${table}`))[0]!.n);

describe('reading', () => {
  test('someone without access sees no region, schema, slot or old version', async () => {
    for (const t of ['cortex.region', 'cortex.schema', 'cortex.slot', 'cortex.slot_trace', 'senses.stimulus'])
      expect(await count(eve, t), t).toBe(0);
  });
  test('nobody signed in sees nothing', async () => {
    for (const t of ['cortex.region', 'cortex.schema', 'barrier.principal', 'hippocampus.entity_type'])
      expect(await count(null, t), t).toBe(0);
  });
  test('an admin sees region names but no content', async () => {
    expect(await count(ann, 'cortex.region')).toBe(4);
    for (const t of [
      'cortex.schema',
      'cortex.slot',
      'cortex.slot_trace',
      'senses.stimulus',
      'hippocampus.memory',
    ])
      expect(await count(ann, t), t).toBe(0);
  });
  test('the owner of another region sees nothing of this one', async () => {
    expect((await db.as(dee, 'select name from cortex.region')).map((r) => r.name)).toEqual(['Finance']);
    expect(await count(dee, 'cortex.schema')).toBe(0);
  });
  test('a right on a region covers the regions inside it, except a sensitive one', async () => {
    const names = (await db.as(cas, 'select name from cortex.region order by name')).map((r) => r.name);
    expect(names).toEqual(['Belgium', 'Sales']);
    expect(hr).toBeTruthy();
  });
  test('a slot for a smaller audience hides the schema name when nothing else is left', async () => {
    const lee = await db.person('lee');
    await db.as(cas, `select barrier.give_access($1, $2, null, 'read', null, 'test')`, [sales, lee]);
    const k = (await db.as(cas, `select cortex.create_schema($1, 'Secret merger', '', null) id`, [sales]))[0]!
      .id;
    const own = await db.one(
      `with a as (insert into barrier.audience (name) values ('cas only') returning id)
       insert into barrier.audience_role select a.id, r.id from a, barrier.role r
       where r.kind = 'person' and r.name = $1 returning audience_id`,
      [cas],
    );
    await db.as(cas, `select cortex.create_slot($1, 'rule', 'Rule', $2)`, [k, own]);
    const seen = async (p: string) =>
      (await db.as(p, 'select name from cortex.schema order by name')).map((r) => r.name);
    expect(await seen(lee)).toEqual(['Falcon takeover']);
    expect(await seen(cas)).toEqual(['Falcon takeover', 'Secret merger']);
  });
  test('access that ended or expired stops at once, and a disabled person sees nothing', async () => {
    const fay = await db.person('fay');
    await db.as(cas, `select barrier.give_access($1, $2, null, 'read', now() + interval '1 hour', 'test')`, [
      sales,
      fay,
    ]);
    expect(await count(fay, 'cortex.slot')).toBe(1);
    await db.owner.query(
      `update barrier."grant" set expires_at = now() - interval '1 second' where principal_id = $1`,
      [fay],
    );
    expect(await count(fay, 'cortex.slot')).toBe(0);
    await db.owner.query(`update barrier."grant" set expires_at = null where principal_id = $1`, [fay]);
    expect(await count(fay, 'cortex.slot')).toBe(1);
    await db.owner.query(`update barrier.principal set status = 'disabled' where id = $1`, [fay]);
    expect(await count(fay, 'cortex.slot')).toBe(0);
  });
});

describe('writing', () => {
  test('the web server cannot write to any table directly', async () => {
    const tries = [
      `update cortex.slot set content_md = 'x'`,
      `insert into barrier."grant" (principal_id, permission, region_id, approved_by_id) values ('${ann}', 'read', '${sales}', '${ann}')`,
      `insert into barrier.principal_role select '${eve}', id from barrier.role`,
      `update cortex.region set owner_id = '${ann}'`,
      `delete from barrier.audit_log`,
      `insert into hippocampus.memory (content) values ('x')`,
      `update brainstem.setting set value = '1'`,
      `select * from barrier.session`,
      `select preferences from barrier.principal`,
    ];
    for (const sql of tries) await expect(db.as(ann, sql), sql).rejects.toMatchObject({ code: '42501' });
  });
  test('an edit saves the text, history, lock, stimulus, event and audit line together', async () => {
    const s = (await db.owner.query('select * from cortex.slot where id = $1', [slot])).rows[0];
    expect(s).toMatchObject({ version: 2, locked_by_id: cas });
    const trace = (
      await db.owner.query('select * from cortex.slot_trace where slot_id = $1 and version = 2', [slot])
    ).rows[0];
    const stim = (await db.owner.query('select * from senses.stimulus where id = $1', [trace.stimulus_id]))
      .rows[0];
    expect(stim).toMatchObject({ source_rank: 'person', kind: 'manual_edit', author_ref: `person:${cas}` });
    expect(
      Number(await db.one('select count(*) from brainstem.event where trace_id = $1', [stim.trace_id])),
    ).toBe(2);
    expect(await db.one('select action from barrier.audit_log where trace_id = $1', [stim.trace_id])).toBe(
      'save_slot',
    );
  });
  test('writing over a version you have not seen is refused', async () => {
    await expect(db.as(cas, `select cortex.save_slot($1, 1, 'old')`, [slot])).rejects.toMatchObject({
      code: 'EG409',
    });
  });
  test('two people who save at the same time: one wins, the other hears it', async () => {
    const s = (await db.as(cas, `select cortex.create_slot($1, 'rule', 'Race') id`, [schema]))[0]!.id;
    const r = await Promise.allSettled(
      ['a', 'b', 'c'].map((t) => db.as(cas, `select cortex.save_slot($1, 1, $2)`, [s, t])),
    );
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });
  test('someone who may only read cannot edit, but can suggest', async () => {
    const gus = await db.person('gus');
    await db.as(cas, `select barrier.give_access($1, $2, null, 'read', null, 'test')`, [sales, gus]);
    await expect(db.as(gus, `select cortex.save_slot($1, 2, 'x')`, [slot])).rejects.toMatchObject(refused);
    const item = (await db.as(gus, `select cortex.suggest($1, 'The price is 13.') id`, [slot]))[0]!.id;
    await expect(db.as(gus, `select cortex.decide_suggestion($1, true)`, [item])).rejects.toMatchObject(
      refused,
    );
    await expect(db.as(eve, `select cortex.suggest($1, 'x')`, [slot])).rejects.toMatchObject(refused);
    await db.as(cas, `select cortex.decide_suggestion($1, true)`, [item]);
    expect(await db.one('select content_md from cortex.slot where id = $1', [slot])).toBe('The price is 13.');
  });
});

describe('giving access', () => {
  test('an admin cannot give themselves access, in any way', async () => {
    const tries: [string, unknown[]][] = [
      [`select barrier.make_admin($1, '{auditor}', 'me')`, [ann]],
      [`select cortex.create_schema($1, 'x', '', null)`, [sales]],
      [`select cortex.save_slot($1, 3, 'x')`, [slot]],
    ];
    for (const [sql, args] of tries) await expect(db.as(ann, sql, args), sql).rejects.toMatchObject(refused);
    await db.as(ann, `select barrier.give_access($1, $2, null, 'read', null, 'curious')`, [sales, ann]);
    await db.as(ann, `select cortex.propose_owner($1, $2, null, 'mine')`, [sales, ann]);
    const asked = await db.owner.query(
      `select id from barrier.approval where status = 'open' and requested_by_id = $1`,
      [ann],
    );
    expect(asked.rows).toHaveLength(2);
    for (const { id } of asked.rows)
      for (const p of [ann, bob, dee, eve])
        await expect(db.as(p, 'select barrier.decide($1, true)', [id])).rejects.toMatchObject(refused);
    expect(await count(ann, 'cortex.schema')).toBe(0);
  });
  test('the owner decides on a request that an admin passes on, and it then works', async () => {
    await db.as(eve, `select barrier.request_access('How do we price Falcon?')`);
    const ask = await db.one(
      `select id from barrier.approval where action = 'access_request' and status = 'open'`,
    );
    expect(await count(eve, 'barrier.approval')).toBe(1);
    await db.as(ann, 'select barrier.pass_on($1, $2)', [ask, sales]);
    const a = await db.one(
      `select id from barrier.approval where action = 'grant_access' and payload ->> 'principal_id' = $1`,
      [eve],
    );
    await expect(db.as(ann, 'select barrier.decide($1, true)', [a])).rejects.toMatchObject(refused);
    expect(await count(eve, 'cortex.schema')).toBe(0);
    await db.as(cas, 'select barrier.decide($1, true)', [a]);
    expect(await count(eve, 'cortex.schema')).toBe(1);
    await expect(db.as(cas, 'select barrier.decide($1, true)', [a])).rejects.toMatchObject(refused);
  });
  test('an admin names someone else as owner of an empty region, but never themselves', async () => {
    const [hal, legal] = [await db.person('hal'), await db.region('Legal')];
    const propose = async (who: string, owner: string, deputy: string | null = null) =>
      (await db.as(who, `select cortex.propose_owner($1, $2, $3, '') r`, [legal, owner, deputy]))[0]!.r;
    // Also not as the stand-in, and not when someone else asks it for them.
    expect(await propose(bob, bob)).toBe('waiting');
    expect(await propose(bob, hal, bob)).toBe('waiting');
    const asked = (await db.owner.query(`select id from barrier.approval where region_id = $1`, [legal]))
      .rows;
    expect(asked).toHaveLength(2);
    for (const a of asked)
      for (const p of [bob, hal, cas, eve])
        await expect(db.as(p, 'select barrier.decide($1, true)', [a.id])).rejects.toMatchObject(refused);
    expect((await db.as(bob, 'select barrier.waits_for($1) w', [asked[0].id]))[0]!.w).toEqual(['ann']);
    expect((await db.as(eve, 'select barrier.waits_for($1) w', [asked[0].id]))[0]!.w).toBeNull();
    expect(await db.as(eve, 'select * from barrier.region_requests()')).toEqual([]);
    expect(await db.one('select owner_id from cortex.region where id = $1', [legal])).toBeNull();
    expect(await propose(ann, hal)).toBe('done');
    await db.as(hal, `select cortex.create_schema($1, 'x', '', null)`, [legal]);
  });
  test('the owner and the stand-in are two different people, and a stand-in cannot replace the owner', async () => {
    const [ina, jon] = [await db.person('ina'), await db.person('jon')];
    const region = await db.region('Support', ina);
    const propose = (who: string, owner: string, deputy: string | null) =>
      db.as(who, `select cortex.propose_owner($1, $2, $3, '') r`, [region, owner, deputy]);
    await expect(propose(ina, ina, ina)).rejects.toMatchObject({ code: 'EG400' });
    await expect(
      db.owner.query('update cortex.region set deputy_id = owner_id where id = $1', [region]),
    ).rejects.toMatchObject({ code: '23514' });
    expect((await propose(ina, ina, jon))[0]!.r).toBe('done');
    expect((await propose(jon, jon, null))[0]!.r).toBe('waiting');
    const a = await db.one(`select id from barrier.approval where region_id = $1 and status = 'open'`, [
      region,
    ]);
    await expect(db.as(jon, 'select barrier.decide($1, true)', [a])).rejects.toMatchObject(refused);
    expect(await db.one('select owner_id from cortex.region where id = $1', [region])).toBe(ina);
  });
  test('taking over a region with knowledge needs its present owner', async () => {
    await db.as(ann, `select cortex.propose_owner($1, $2, null, 'reorganisation')`, [sales, bob]);
    const a = await db.one(
      `select id from barrier.approval where action = 'assign_owner' and payload ->> 'owner_id' = $1 and region_id = $2`,
      [bob, sales],
    );
    await expect(db.as(bob, 'select barrier.decide($1, true)', [a])).rejects.toMatchObject(refused);
    await db.as(cas, 'select barrier.decide($1, false)', [a]);
    expect(await db.one('select owner_id from cortex.region where id = $1', [sales])).toBe(cas);
  });
  test('a group on a sensitive region is refused, and more than 50 people needs a second person', async () => {
    const group = await db.one(
      `insert into barrier.role (name, kind, directory_group_id) values ('All staff', 'group', 'g1') returning id`,
    );
    await db.owner.query(
      `with p as (insert into barrier.principal (type, name) select 'user', 'p' || i from generate_series(1, 51) i returning id)
      insert into barrier.principal_role select id, $1 from p`,
      [group],
    );
    const own = await db.region('Payroll', cas, undefined, true);
    await db.owner.query(
      'delete from barrier.principal_role where principal_id in (select principal_id from barrier.principal_role where role_id = $1 limit 10) and role_id = $1',
      [group],
    );
    await expect(
      db.as(cas, `select barrier.give_access($1, null, $2, 'read', null, '')`, [own, group]),
    ).rejects.toMatchObject(refused);
    expect(
      (await db.as(cas, `select barrier.give_access($1, null, $2, 'read', null, '') r`, [belgium, group]))[0]!
        .r,
    ).toBe('done');
    await db.owner.query(
      `with p as (insert into barrier.principal (type, name) select 'user', 'q' || i from generate_series(1, 20) i returning id)
      insert into barrier.principal_role select id, $1 from p`,
      [group],
    );
    expect(
      (await db.as(cas, `select barrier.give_access($1, null, $2, 'read', null, '') r`, [sales, group]))[0]!
        .r,
    ).toBe('waiting');
  });
  test('an agent can only read, and needs an owner, a purpose and an end date', async () => {
    await expect(
      db.owner.query(`insert into barrier.principal (type, name) values ('agent', 'bot')`),
    ).rejects.toMatchObject({ code: '23514' });
    const bot = await db.one(
      `insert into barrier.principal (type, name, owner_id, purpose, acts_for, expires_at)
      values ('agent', 'bot', $1, 'test', 'itself', now() + interval '1 day') returning id`,
      [cas],
    );
    await expect(
      db.as(cas, `select barrier.give_access($1, $2, null, 'edit', null, '')`, [sales, bot]),
    ).rejects.toMatchObject(refused);
  });
});

describe('risky actions need two people', () => {
  test('a new admin, a sensitive setting and a new app', async () => {
    await db.owner.query(
      `insert into brainstem.setting (key, value, needs_second) values ('test.weight', '1', true), ('test.language', '"en"', false)`,
    );
    expect((await db.as(ann, `select brainstem.change_setting('test.language', '"nl"', '') r`))[0]!.r).toBe(
      'done',
    );
    expect((await db.as(ann, `select brainstem.change_setting('test.weight', '2', '') r`))[0]!.r).toBe(
      'waiting',
    );
    expect((await db.as(ann, `select barrier.make_admin($1, '{access_admin}', '') r`, [dee]))[0]!.r).toBe(
      'waiting',
    );
    const conn = (
      await db.as(ann, `select senses.add_connection('slack', 'Slack', 'push', 'secret', '') id`)
    )[0]!.id;
    await expect(
      db.as(ann, `select senses.set_connection_status($1, 'active')`, [conn]),
    ).rejects.toMatchObject(refused);
    const open = (
      await db.owner.query(`select id, action from barrier.approval where status = 'open'
      and action in ('change_setting', 'make_admin', 'connect_app')`)
    ).rows;
    expect(open).toHaveLength(3);
    for (const a of open) {
      await expect(db.as(ann, 'select barrier.decide($1, true)', [a.id])).rejects.toMatchObject(refused);
      await expect(db.as(dee, 'select barrier.decide($1, true)', [a.id])).rejects.toMatchObject(refused);
      await db.as(bob, 'select barrier.decide($1, true)', [a.id]);
    }
    expect(await db.one(`select value from brainstem.setting where key = 'test.weight'`)).toBe(2);
    expect(await db.one('select status from senses.connection where id = $1', [conn])).toBe('active');
  });
  test('a part of an app is linked to a region only after its owner agrees', async () => {
    const conn = await db.one('select id from senses.connection limit 1');
    expect(
      (await db.as(ann, `select senses.bind_region($1, 'space', 'C1', $2, '') r`, [conn, finance]))[0]!.r,
    ).toBe('waiting');
    const a = await db.one(
      `select id from barrier.approval where action = 'bind_region' and status = 'open'`,
    );
    for (const p of [ann, bob, cas])
      await expect(db.as(p, 'select barrier.decide($1, true)', [a])).rejects.toMatchObject(refused);
    expect(Number(await db.one('select count(*) from senses.region_binding'))).toBe(0);
    await db.as(dee, 'select barrier.decide($1, true)', [a]);
    expect(Number(await db.one('select count(*) from senses.region_binding'))).toBe(1);
  });
});

describe('the super admin', () => {
  let sue: string, gil: string;
  beforeAll(async () => {
    [sue, gil] = [await db.person('sue'), await db.person('gil')];
    await db.admin(sue, 'super_admin');
  });
  const result = async (sql: string, args: unknown[] = []) =>
    Object.values((await db.as(sue, sql, args))[0]!)[0];
  test('does alone what other admins need a second person for, and all of it is in the log', async () => {
    const region = await db.region('Board', dee);
    const conn = await result(`select senses.add_connection('slack', 'Slack 2', 'push', 'secret', '')`);
    expect(await db.one('select status from senses.connection where id = $1', [conn])).toBe('active');
    expect(await result(`select senses.bind_region($1, 'space', 'C9', $2, '')`, [conn, region])).toBe('done');
    expect(await result(`select brainstem.change_setting('test.weight', '3', '')`)).toBe('done');
    expect(await result(`select barrier.make_admin($1, '{auditor}', '')`, [gil])).toBe('done');
    // Reading is not automatic. It takes a step that everyone can find back.
    expect(await count(sue, 'cortex.schema')).toBe(0);
    expect(await result(`select barrier.give_access($1, $2, null, 'read', null, '')`, [sales, sue])).toBe(
      'done',
    );
    expect(await count(sue, 'cortex.schema')).toBe(1);
    expect(await result(`select cortex.propose_owner($1, $2, null, '')`, [region, sue])).toBe('done');
    const lines = (await db.as(sue, 'select action from barrier.audit_lines(null, null)')).map(
      (l) => l.action,
    );
    for (const what of [
      'connect_app',
      'bind_region',
      'change_setting',
      'make_admin',
      'grant_access',
      'assign_owner',
    ])
      expect(lines).toContain(`alone.${what}`);
    expect(await count(sue, 'barrier.approval where requested_by_id = barrier.me()')).toBe(0);
  });
  test('decides on every request of someone else', async () => {
    await db.as(ann, `select barrier.give_access($1, $2, null, 'read', null, '')`, [finance, gil]);
    const a = await db.one(
      `select id from barrier.approval where status = 'open' and payload ->> 'principal_id' = $1`,
      [gil],
    );
    await db.as(sue, 'select barrier.decide($1, true)', [a]);
    expect(await db.as(gil, `select cortex.my_regions('read') r`)).toEqual([{ r: finance }]);
  });
  test('cannot be named or removed by another admin, and there is always one', async () => {
    for (const sql of [
      `select barrier.make_admin($1, '{super_admin}', '')`,
      `select barrier.make_admin($1, '{auditor,super_admin}', '')`,
    ])
      await expect(db.as(ann, sql, [bob])).rejects.toMatchObject(refused);
    for (const who of [ann, sue])
      await expect(db.as(who, `select barrier.end_admin($1, 'super_admin')`, [sue])).rejects.toMatchObject(
        refused,
      );
    await db.as(sue, `select barrier.make_admin($1, '{super_admin}', '')`, [gil]);
    await db.as(sue, `select barrier.end_admin($1, 'super_admin')`, [sue]);
    expect(await result('select barrier.is_admin($1)', ['auditor'])).toBe(false);
    await expect(db.as(sue, `select barrier.decide($1, true)`, [crypto.randomUUID()])).rejects.toMatchObject(
      refused,
    );
  });
});

describe('the first day', () => {
  test('the code works once, and the first person is the super admin', async () => {
    const fresh = await testDatabase();
    try {
      const [one, two, three] = [
        await fresh.person('one'),
        await fresh.person('two'),
        await fresh.person('three'),
      ];
      const code = createHash('sha256').update('code').digest();
      await fresh.owner.query(
        `insert into barrier.setup_code values ($1, 'first_admin', now() + interval '1 hour')`,
        [code],
      );
      await expect(
        fresh.as(one, 'select barrier.first_admin($1)', [Buffer.from('wrong')]),
      ).rejects.toMatchObject(refused);
      await fresh.as(one, 'select barrier.first_admin($1)', [code]);
      await expect(fresh.as(two, 'select barrier.first_admin($1)', [code])).rejects.toMatchObject(refused);
      expect((await fresh.as(one, `select barrier.is_admin('super_admin') r`))[0]!.r).toBe(true);
      const name = async (by: string, p: string) =>
        (
          await fresh.as(by, `select barrier.make_admin($1, '{access_admin,connection_admin}', '') r`, [p])
        )[0]!.r;
      expect(await name(one, two)).toBe('done');
      expect(await name(two, three)).toBe('waiting');
    } finally {
      await fresh.stop();
    }
  });
});

describe('audit log', () => {
  test('nobody can change it, and a change behind its back is noticed', async () => {
    expect(await db.as(ann, 'select * from barrier.audit_check()')).toEqual([]);
    await expect(db.owner.query(`update barrier.audit_log set action = 'x'`)).rejects.toMatchObject({
      code: 'EG001',
    });
    await expect(db.owner.query('truncate barrier.audit_log')).rejects.toMatchObject({ code: 'EG001' });
    const c = await db.owner.connect();
    await c.query('begin');
    await c.query('alter table barrier.audit_log disable trigger append_only');
    await c.query(
      `update barrier.audit_log set action = 'x' where id = (select id from barrier.audit_log where action = 'save_slot' limit 1)`,
    );
    expect((await c.query('select problem from barrier.audit_check()')).rows).toEqual([
      { problem: 'changed' },
    ]);
    await c.query('rollback');
    c.release();
  });
  test('only the security officer and the auditor can read it', async () => {
    await expect(db.as(cas, 'select * from barrier.audit_lines(null, null)')).rejects.toMatchObject(refused);
    await expect(db.as(ann, 'select * from barrier.audit_log')).rejects.toMatchObject({ code: '42501' });
    expect((await db.as(ann, 'select * from barrier.audit_lines(null, null)')).length).toBeGreaterThan(5);
  });
  test('an action that cannot be recorded does not happen', async () => {
    const before = await db.one('select version from cortex.slot where id = $1', [slot]);
    await db.owner.query(
      `alter table barrier.audit_log add constraint broken check (action <> 'save_slot') not valid`,
    );
    await expect(
      db.as(cas, `select cortex.save_slot($1, $2, 'not recorded')`, [slot, before]),
    ).rejects.toThrow();
    await db.owner.query('alter table barrier.audit_log drop constraint broken');
    expect(await db.one('select version from cortex.slot where id = $1', [slot])).toBe(before);
  });
});

test('every table has row security, also the monthly parts', async () => {
  const open =
    await db.owner.query(`select c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('brainstem','barrier','cortex','senses','hippocampus','recall') and c.relkind in ('r','p') and not c.relrowsecurity`);
  expect(open.rows).toEqual([]);
});

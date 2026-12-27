import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { DatabaseUser } from '../../packages/brainstem/src/migrate.ts';

const host = process.env.TEST_DATABASE_HOST ?? '127.0.0.1:55432';
export const template = 'engram_test_template';
export const ownerUrl = (db: string) => `postgres://engram_owner:dev@${host}/${db}`;
export const passwords: Record<DatabaseUser, string> = {
  engram_web: 'web',
  engram_intake: 'intake',
  engram_orchestrator: 'orchestrator',
  engram_directory: 'directory',
};
export const userUrl = (user: DatabaseUser, db: string) =>
  `postgres://${user}:${passwords[user]}@${host}/${db}`;

export type Row = Record<string, any>;

/** A database of its own, with helpers to act as a person. */
export async function testDatabase() {
  const name = `engram_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
  await admin.connect();
  // Copying a template is not possible while another copy is being made.
  await admin.query('select pg_advisory_lock(7100)');
  await admin.query(`create database ${name} template ${template}`);
  await admin.query('select pg_advisory_unlock(7100)');
  const owner = new pg.Pool({ connectionString: ownerUrl(name), max: 4 });
  // The database is dropped at the end, which breaks idle connections.
  owner.on('error', () => {});
  const pools = new Map<DatabaseUser, pg.Pool>();
  const pool = (user: DatabaseUser) => {
    let p = pools.get(user);
    if (!p) {
      p = new pg.Pool({ connectionString: userUrl(user, name), max: 6 });
      p.on('error', () => {});
      pools.set(user, p);
    }
    return p;
  };

  async function run(
    user: DatabaseUser,
    person: string | null,
    sql: string,
    args: unknown[] = [],
  ): Promise<Row[]> {
    const c = await pool(user).connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.principal_id', $1, true)`, [person ?? '']);
      const { rows } = await c.query(sql, args);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }

  return {
    name,
    owner,
    run,
    as: (person: string | null, sql: string, args?: unknown[]) => run('engram_web', person, sql, args),
    async one(sql: string, args: unknown[] = []): Promise<any> {
      const { rows } = await owner.query(sql, args);
      return rows[0] ? Object.values(rows[0])[0] : undefined;
    },
    async person(name: string): Promise<string> {
      const { rows } = await owner.query(
        `insert into barrier.principal (type, name, email) values ('user', $1, $1 || '@example.com') returning id`,
        [name],
      );
      return rows[0].id;
    },
    async admin(person: string, ...kinds: string[]) {
      await owner.query(
        `insert into barrier.principal_role select $1, id from barrier.role where kind = any ($2) on conflict do nothing`,
        [
          person,
          kinds.length ? kinds : ['system_admin', 'access_admin', 'connection_admin', 'security_officer'],
        ],
      );
    },
    async region(name: string, ownerId?: string, parent?: string, sensitive = false): Promise<string> {
      const { rows } = await owner.query(
        `insert into cortex.region (name, owner_id, owner_accepted_at, parent_id, is_sensitive)
         values ($1, $2::uuid, case when $2::uuid is null then null else now() end, $3, $4) returning id`,
        [name, ownerId ?? null, parent ?? null, sensitive],
      );
      return rows[0].id;
    },
    async stop() {
      await Promise.all([owner.end(), ...[...pools.values()].map((p) => p.end())]);
      await admin.query(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}
export type TestDatabase = Awaited<ReturnType<typeof testDatabase>>;

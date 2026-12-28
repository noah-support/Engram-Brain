import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const folder = new URL('../migrations/', import.meta.url);

/** Runs the migrations that have not run yet. Each one succeeds as a whole or not at all. */
export async function migrate(url: string, log: (line: string) => void = () => {}): Promise<number> {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    // Only one process at a time.
    await db.query('select pg_advisory_lock(7000)');
    await db.query(
      `create table if not exists public.migration (
         name text primary key, checksum text not null, ran_at timestamptz not null default now())`,
    );
    const done = new Map(
      (await db.query('select name, checksum from public.migration')).rows.map((r) => [r.name, r.checksum]),
    );
    let ran = 0;
    for (const name of (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(name, folder), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (done.has(name)) {
        if (done.get(name) !== checksum) throw new Error(`Migration ${name} was changed after it ran`);
        continue;
      }
      await db.query('begin');
      try {
        await db.query(sql);
        await db.query('insert into public.migration (name, checksum) values ($1, $2)', [name, checksum]);
        await db.query('commit');
      } catch (error) {
        await db.query('rollback');
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`, { cause: error });
      }
      log(`ran ${name}`);
      ran++;
    }
    return ran;
  } finally {
    await db.end();
  }
}

export const databaseUsers = [
  'engram_web',
  'engram_intake',
  'engram_orchestrator',
  'engram_directory',
] as const;
export type DatabaseUser = (typeof databaseUsers)[number];

/** Gives each database user its password, and nothing else. */
export async function setPasswords(url: string, passwords: Record<DatabaseUser, string>): Promise<void> {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    for (const user of databaseUsers) {
      await db.query(`alter role ${user} login password ${db.escapeLiteral(passwords[user])}`);
    }
  } finally {
    await db.end();
  }
}

// Keeps up with a connected app: who is in it, who may see what, and what was missed.
import type { Database, KeyStore, Row } from '@mineness/brainstem';
import { NoAccess, type OpenApp, Wait } from '@mineness/connector-kit';
import { type Connectors, type Lane, take } from './thalamus.ts';

export interface SyncParts {
  db: Database;
  keys: KeyStore;
  connectors: Connectors;
  fetcher?: typeof fetch;
}

/** Compares people, spaces and members with the app, and gives what was read before its new audience. */
async function compare(p: SyncParts, c: Row, app: OpenApp) {
  const { address } = await app.check();
  for await (const people of app.people())
    await p.db.as({}, (tx) =>
      tx.rows('select senses.sync_people($1, $2)', [
        c.id,
        JSON.stringify(people.map((x) => ({ ref: x.ref, name: x.name, email: x.email, is_bot: x.isBot }))),
      ]),
    );
  const seen: string[] = [];
  for await (const spaces of app.spaces())
    for (const s of spaces) {
      seen.push(s.ref);
      const linked = await p.db.as({}, (tx) =>
        tx.value('select senses.regions_for($1, $2, $3) is not null', [c.id, s.ref, '']),
      );
      const members = s.isPrivate && linked ? await app.members(s.ref) : null;
      await p.db.as({}, (tx) =>
        tx.rows('select senses.sync_space($1, $2, $3, $4, $5)', [c.id, s.ref, s.name, s.isPrivate, members]),
      );
    }
  // Gone from the app, or no longer shown to us: nobody may read what only came from there.
  await p.db.as({}, (tx) =>
    tx.rows(
      `select senses.close_space(id) from senses.connection_space
       where connection_id = $1 and audience_id is not null and external_ref <> all ($2)`,
      [c.id, seen],
    ),
  );
  await refresh(p.db, c.id);
  await p.db.as({}, (tx) =>
    tx.rows('update senses.connection set address = $2 where id = $1', [c.id, address]),
  );
}

export async function refresh(db: Database, connection: string) {
  while ((await db.as({}, (tx) => tx.value('select senses.refresh_access($1)', [connection]))) > 0);
}

/** Reads one page further in every space that has something to catch up. */
async function catchUp(p: SyncParts, c: Row, app: OpenApp) {
  const spaces = await p.db.as({}, (tx) =>
    tx.rows(
      `select id, external_ref, catch_up_from, catch_up_at, catch_up_lane from senses.connection_space
       where connection_id = $1 and catch_up_from is not null and status = 'active' order by catch_up_lane, catch_up_from desc limit 20`,
      [c.id],
    ),
  );
  for (const s of spaces) {
    const page = await app.history(s.external_ref, s.catch_up_from, s.catch_up_at ?? undefined);
    await p.db.as({}, async (tx) => {
      await take(tx, p.connectors[c.system]!, c.id, page.changes, s.catch_up_lane as Lane);
      // Not when someone asked for an earlier moment in the meantime.
      await tx.rows(
        `update senses.connection_space set catch_up_at = $2, catch_up_from = case when $2::text is null then null else catch_up_from end
         where id = $1 and catch_up_from = $3 and catch_up_at is not distinct from $4`,
        [s.id, page.next ?? null, s.catch_up_from, s.catch_up_at],
      );
    });
  }
  return spaces.length;
}

/** One round for one connection. After repeated failures the app gets a rest, and is then tried carefully. */
export async function syncConnection(p: SyncParts, c: Row): Promise<'ok' | 'wait' | 'failed'> {
  const set = (sql: string, args: unknown[] = []) =>
    p.db.as({}, (tx) => tx.rows(`update senses.connection set ${sql} where id = $1`, [c.id, ...args]));
  try {
    const connector = p.connectors[c.system];
    if (!connector) throw new Error('Unknown app');
    const secret = connector.secret.parse(JSON.parse(await p.keys.get(c.secret_ref)));
    const app = connector.open(secret, p.fetcher ?? fetch);
    if (c.due) {
      await set('sync_wanted = false');
      await compare(p, c, app);
      await set('synced_at = now()');
    }
    await catchUp(p, c, app);
    if (c.failures || c.status === 'failing')
      await set(
        `failures = 0, retry_at = null, status = case when status = 'failing' then 'active' else status end`,
      );
    return 'ok';
  } catch (error) {
    if (error instanceof Wait) {
      await set('sync_wanted = sync_wanted or $3, retry_at = now() + make_interval(secs => $2)', [
        error.seconds,
        !!c.due,
      ]);
      return 'wait';
    }
    await set(
      `failures = failures + 1, sync_wanted = sync_wanted or $3, retry_at = now() + make_interval(mins => least(60, 2 ^ failures)::int),
       status = case when (failures >= 4 or $2) and status = 'active' then 'failing' else status end`,
      [error instanceof NoAccess, !!c.due],
    );
    throw error;
  }
}

/** Access that could not be checked for two days closes. */
export async function closeUnchecked(db: Database) {
  const closed = await db.as({}, (tx) => tx.value('select senses.close_unchecked()'));
  if (closed)
    for (const c of await db.as({}, (tx) => tx.rows('select id from senses.connection')))
      await refresh(db, c.id);
  return closed as number;
}

/** Links that changed take effect within seconds. Everything else once an hour, or when the app reports a change. */
export async function syncAll(p: SyncParts, failed: (connection: string, error: Error) => void) {
  const events = await p.db.as({}, (tx) =>
    tx.rows(
      `update brainstem.event set dispatched_at = now() where dispatched_at is null
         and name in ('binding.changed', 'connection.approved') returning subject_id`,
    ),
  );
  for (const id of new Set(events.map((e) => e.subject_id))) {
    await refresh(p.db, id);
    await p.db.as({}, (tx) =>
      tx.rows('update senses.connection set sync_wanted = true, synced_at = null where id = $1', [id]),
    );
  }
  const list = await p.db.as({}, (tx) =>
    tx.rows(
      `select * from (select c.*, (synced_at is null or synced_at < now() - interval '1 hour'
           or (sync_wanted and synced_at < now() - interval '2 minutes')) as due from senses.connection c) x
       where status in ('active', 'failing') and mode <> 'practice' and (retry_at is null or retry_at < now())
         and (due or exists (select from senses.connection_space s where s.connection_id = x.id and s.catch_up_from is not null))`,
    ),
  );
  // Side by side, so that a slow app does not hold up another one.
  await Promise.all(list.map((c) => syncConnection(p, c).catch((error) => failed(c.id, error))));
}

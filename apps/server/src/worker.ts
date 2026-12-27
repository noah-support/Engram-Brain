import { syncDirectory } from '@engram/barrier';
import { Database, loadConfig, version } from '@engram/brainstem';
import { directoryFrom, openParts } from './parts.ts';

const config = loadConfig();
const { log, keys, directoryDb, db: webDb } = openParts(config);
await webDb.close();
const db = new Database(config.databaseUrl('engram_orchestrator'), { max: 10, timeoutMs: 120_000 });

let stopping = false;
const running = new Set<Promise<void>>();
const timers = new Set<NodeJS.Timeout>();

/** Runs a job again and again. A failure is logged and tried again the next time; it never stops the worker. */
function every(seconds: number, name: string, job: () => Promise<unknown>) {
  const run = async () => {
    if (stopping) return;
    const work = job().then(
      () => {},
      (error) =>
        log.error({ job: name, problem: (error as Error).name, code: (error as { code?: string }).code }),
    );
    running.add(work);
    await work;
    running.delete(work);
    if (stopping) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void run();
    }, seconds * 1000);
    timers.add(timer);
  };
  void run();
}

every(20, 'heartbeat', () =>
  db.as({}, (tx) =>
    tx.rows(
      `insert into brainstem.heartbeat values ('worker', now(), $1)
       on conflict (name) do update set at = excluded.at, version = excluded.version`,
      [version],
    ),
  ),
);
every(5, 'notifications', () => db.as({}, (tx) => tx.rows('select brainstem.notify_people()')));
every(3600, 'daily', () => db.as({}, (tx) => tx.rows('select barrier.daily()')));
every(3600, 'audit check', async () => {
  const problems = await db.as({}, (tx) => tx.rows('select * from barrier.audit_check()'));
  if (problems.length)
    log.error({ job: 'audit check', problems: problems.length }, 'the audit log was changed');
});
every(300, 'directory', async () => {
  const settings = await directoryDb.as({}, (tx) =>
    tx.value(`select value from brainstem.setting where key = 'directory'`),
  );
  const directory = await directoryFrom(settings, keys);
  if (directory) log.info({ job: 'directory', ...(await syncDirectory(directoryDb, directory)) });
});
log.info('worker ready');

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    for (const t of timers) clearTimeout(t);
    setTimeout(() => process.exit(1), 25_000).unref();
    await Promise.all(running);
    await Promise.all([db.close(), directoryDb.close()]);
    process.exit(0);
  });

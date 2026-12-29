import { MailSettings, mailer, syncDirectory } from '@mineness/barrier';
import { Database, loadConfig, product, version } from '@mineness/brainstem';
import { modelFrom, Reader, Worker } from '@mineness/orchestrator';
import { mailNews } from '@mineness/recall';
import { closeUnchecked, syncAll } from '@mineness/senses';
import { connectors, directoryFrom, openParts } from './parts.ts';

const config = loadConfig();
const { log, keys, directoryDb, db: webDb, intakeDb } = openParts(config);
await Promise.all([webDb.close(), intakeDb.close()]);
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
every(20, 'mail', async () => {
  const value = await db.as({}, (tx) => tx.value(`select value from brainstem.setting where key = 'mail'`));
  // Without a mail server, the news is only in the portal.
  if (!value) return;
  const s = MailSettings.parse(value);
  const { send } = mailer(s, s.secretRef ? await keys.get(s.secretRef) : '');
  await mailNews(db, {
    url: config.url,
    product: product.name,
    send,
    failed: (error) => log.warn({ job: 'mail', code: (error as { code?: string }).code }),
  });
});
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

// Connected apps
const parts = { db, keys, connectors };
every(10, 'apps', () =>
  syncAll(parts, (connection, error) => log.warn({ job: 'apps', connection, problem: error.name })),
);
every(3600, 'unchecked access', async () => {
  const closed = await closeUnchecked(db);
  if (closed) log.warn({ job: 'unchecked access', closed });
});
every(86_400, 'daily for sources', () => db.as({}, (tx) => tx.rows('select senses.daily()')));

// Reading with AI. Until every kind of work has a model with a key, messages wait in the queue.
let reading: { settings: string; worker: Worker } | null = null;
every(30, 'AI settings', async () => {
  const rows = await db.as({}, (tx) =>
    tx.rows(`select key, value from brainstem.setting where key like 'ai.provider.%' or key like 'ai.work.%'
      order by key`),
  );
  const settings = JSON.stringify(rows);
  if (settings === reading?.settings) return;
  reading = null;
  const model = await modelFrom(Object.fromEntries(rows.map((r) => [r.key, r.value])), (ref) =>
    keys.get(ref),
  );
  if (!model) return;
  reading = {
    settings,
    worker: new Worker({
      db,
      reader: new Reader({ db, model }),
      failed: (stimulus, error) =>
        log.warn({
          job: 'read',
          stimulus,
          problem: error.name,
          status: (error as { status?: number }).status,
          code: (error as { code?: string }).code,
        }),
    }),
  };
});
every(1, 'read', async () => reading?.worker.step());
log.info('worker ready');

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    for (const t of timers) clearTimeout(t);
    setTimeout(() => process.exit(1), 25_000).unref();
    await Promise.all([...running, reading?.worker.idle()]);
    await Promise.all([db.close(), directoryDb.close()]);
    process.exit(0);
  });

// Run inside the worker, because only that part has both the keys and a way to the AI provider.
import { Database, FileKeyStore, loadConfig } from '@mineness/brainstem';
import { checkModels } from '@mineness/orchestrator';

const names = { read: 'Read messages', choose: 'Choose between names', judge: 'Compare facts' };
const config = loadConfig();
const keys = new FileKeyStore(config.keyFolder, config.secret('master_key'));
const db = new Database(config.databaseUrl('engram_orchestrator'), { max: 1 });
try {
  const rows = await db.as({}, (tx) =>
    tx.rows(
      `select key, value from brainstem.setting where key like 'ai.provider.%' or key like 'ai.work.%'`,
    ),
  );
  const checked = await checkModels(Object.fromEntries(rows.map((r) => [r.key, r.value])), (ref) =>
    keys.get(ref),
  );
  for (const c of checked) {
    const status = c.status ? ` (${c.status})` : '';
    console.log(`${names[c.work]}, ${c.provider} ${c.model}: ${c.result}${status}`);
    if (c.reason) console.log(`  It says: ${c.reason}`);
  }
  if (checked.some((c) => c.noCredit))
    console.log('Add credit or raise the limit at the provider. Mineness goes on by itself after that.');
  if (checked.some((c) => c.result !== 'works')) process.exitCode = 1;
} finally {
  await db.close();
}

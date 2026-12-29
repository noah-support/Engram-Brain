import { access, readFile } from 'node:fs/promises';
import { type Directory, googleDirectory, Login, microsoftDirectory, PasswordLogin } from '@mineness/barrier';
import { type Config, createLog, Database, FileKeyStore, type KeyStore, product } from '@mineness/brainstem';
import slack from '@mineness/connector-slack';
import { registry } from '@mineness/senses';
import { z } from 'zod';

/** The apps that can be connected. */
export const connectors = registry([slack]);

const DirectorySettings = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('google'), actAs: z.email(), secretRef: z.string() }),
  z.object({ kind: z.literal('microsoft'), tenant: z.string(), clientId: z.string(), secretRef: z.string() }),
  /** The directory calls us through SCIM. */
  z.object({ kind: z.literal('scim') }),
]);

export async function directoryFrom(value: unknown, keys: KeyStore): Promise<Directory | null> {
  if (!value) return null;
  const s = DirectorySettings.parse(value);
  if (s.kind === 'google') return googleDirectory({ actAs: s.actAs, key: await keys.get(s.secretRef) });
  if (s.kind === 'microsoft')
    return microsoftDirectory({
      tenant: s.tenant,
      clientId: s.clientId,
      secret: await keys.get(s.secretRef),
    });
  return null;
}

export function openParts(config: Config) {
  const log = createLog(config.logLevel);
  const masterKey = config.secret('master_key');
  const keys = new FileKeyStore(config.keyFolder, masterKey);
  const db = new Database(config.databaseUrl('engram_web'));
  const directoryDb = new Database(config.databaseUrl('engram_directory'), { max: 3, timeoutMs: 60_000 });
  return {
    log,
    keys,
    db,
    directoryDb,
    /** Connects as the database user that can only hand in what an app sends. */
    intakeDb: new Database(config.databaseUrl('engram_intake')),
    url: config.url,
    login: new Login({ db, keys, url: config.url, masterKey }),
    passwords: new PasswordLogin({
      db,
      keys,
      masterKey,
      product: product.name,
      problem: (error) => log.warn({ problem: 'mail not sent', code: (error as { code?: string }).code }),
    }),
  };
}

export const optionalFile = (path: string) =>
  access(path).then(
    () => readFile(path, 'utf8').then((s) => s.trim()),
    () => undefined,
  );

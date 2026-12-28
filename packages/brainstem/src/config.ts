import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { DatabaseUser } from './migrate.ts';

const Env = z.object({
  /** The address people use in their browser. */
  ENGRAM_URL: z.url().default('http://localhost:8080'),
  ENGRAM_PORT: z.coerce.number().default(8080),
  ENGRAM_DB_HOST: z.string().default('127.0.0.1:55432'),
  ENGRAM_DB_NAME: z.string().default('engram'),
  /** One file per secret. Docker mounts this folder. */
  ENGRAM_SECRETS: z.string().default('/run/engram/secrets'),
  ENGRAM_STORE: z.string().default('/var/lib/engram/keys'),
  ENGRAM_S3_URL: z.string().default('http://127.0.0.1:58333'),
  ENGRAM_S3_BUCKET: z.string().default('engram'),
  ENGRAM_LOG_LEVEL: z.string().default('info'),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = Env.parse(env);
  /** From an environment variable in development, otherwise from its file. */
  const secret = (name: string): string => {
    const direct = env[`ENGRAM_SECRET_${name.toUpperCase()}`];
    if (direct) return direct;
    return readFileSync(`${e.ENGRAM_SECRETS}/${name}`, 'utf8').trim();
  };
  return {
    url: e.ENGRAM_URL.replace(/\/$/, ''),
    port: e.ENGRAM_PORT,
    logLevel: e.ENGRAM_LOG_LEVEL,
    keyFolder: e.ENGRAM_STORE,
    s3: { url: e.ENGRAM_S3_URL, bucket: e.ENGRAM_S3_BUCKET },
    secret,
    databaseUrl: (user: DatabaseUser | 'engram_owner') =>
      `postgres://${user}:${encodeURIComponent(secret(`db_${user}`))}@${e.ENGRAM_DB_HOST}/${e.ENGRAM_DB_NAME}`,
  };
}
export type Config = ReturnType<typeof loadConfig>;

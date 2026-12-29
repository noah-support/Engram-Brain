import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../apps/server/src/app.ts';
import slack from '../../connectors/slack/src/index.ts';
import { hash, Login, PasswordLogin } from '../../packages/barrier/src/index.ts';
import { createLog, Database, FileKeyStore } from '../../packages/brainstem/src/index.ts';
import { registry, Thalamus } from '../../packages/senses/src/index.ts';
import { companyLogin } from './company-login.ts';
import { testDatabase, userUrl } from './db.ts';

export const setupCode = 'first-day-code-1234';

/** The whole web server on its own database, with a company login. */
export async function testServer(url = 'http://localhost:8080', fetcher?: typeof fetch) {
  const [data, company, folder] = await Promise.all([
    testDatabase(),
    companyLogin(),
    mkdtemp(join(tmpdir(), 'engram-')),
  ]);
  const db = new Database(userUrl('engram_web', data.name), { max: 8 });
  const directoryDb = new Database(userUrl('engram_directory', data.name), { max: 2 });
  const intakeDb = new Database(userUrl('engram_intake', data.name), { max: 4 });
  const masterKey = 'a-master-key-for-tests-only-123456789';
  const keys = new FileKeyStore(folder, masterKey);
  const login = new Login({ db, keys, url, masterKey });
  /** The mails that would have been sent. */
  const mails: { to: string; text: string }[] = [];
  const passwords = new PasswordLogin({
    db,
    keys,
    masterKey,
    product: 'Mineness',
    send: async (to, _, text) => {
      mails.push({ to, text });
    },
  });
  const app = createApp({
    passwords,
    db,
    directoryDb,
    keys,
    login,
    log: createLog('silent'),
    url,
    fetcher,
    scimToken: 'scim-key',
    thalamus: new Thalamus({ db: intakeDb, keys, connectors: registry([slack]) }),
  });
  await data.owner.query(
    `insert into barrier.setup_code values ($1, 'first_admin', now() + interval '1 hour')`,
    [hash(setupCode)],
  );

  let visitors = 0;
  function browser() {
    // Each browser is another visitor, also for the limits.
    const from = `test-${++visitors}`;
    const jar = new Map<string, string>();
    async function go(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const response = await app.request(url + path, {
        method,
        headers: {
          'x-real-ip': from,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          ...(method === 'GET' ? {} : { origin: url, 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const line of response.headers.getSetCookie()) {
        const [, k, v] = line.match(/^([^=]+)=([^;]*)/)!;
        if (v) jar.set(k!, v);
        else jar.delete(k!);
      }
      return response;
    }
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await go(method, `/api${path}`, body);
      return { status: response.status, body: (await response.json()) as any };
    };
    return {
      jar,
      go,
      api,
      get: async (path: string) => (await api('GET', path)).body,
      async signIn(person: string, options: { strong?: boolean; claims?: Record<string, unknown> } = {}) {
        const start = await go('GET', `/auth/start?back=/explore${options.strong ? '&strong=1' : ''}`);
        const back = company.approve(start.headers.get('location')!, {
          sub: `id-${person}`,
          email: `${person}@example.com`,
          email_verified: true,
          name: person,
          ...options.claims,
        });
        return go('GET', back);
      },
    };
  }

  async function install() {
    const first = browser();
    await first.api('POST', '/setup/login', {
      code: setupCode,
      issuer: company.url,
      clientId: 'engram',
      clientSecret: 'shh',
      domains: ['example.com'],
    });
    const { to } = (await (await first.go('POST', '/auth/setup', { code: setupCode })).json()) as {
      to: string;
    };
    await first.go(
      'GET',
      company.approve(to, { sub: 'id-ann', email: 'ann@example.com', email_verified: true, name: 'ann' }),
    );
    return first;
  }

  return {
    data,
    db,
    directoryDb,
    company,
    app,
    browser,
    install,
    mails,
    keys,
    async stop() {
      await Promise.all([db.close(), directoryDb.close(), intakeDb.close(), company.stop()]);
      await data.stop();
      await rm(folder, { recursive: true });
    },
  };
}

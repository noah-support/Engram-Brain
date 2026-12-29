import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { loadConfig } from '@mineness/brainstem';
import { Thalamus } from '@mineness/senses';
import { createApp } from './app.ts';
import { connectors, openParts } from './parts.ts';

const config = loadConfig();
const parts = openParts(config);
const app = createApp({
  ...parts,
  scimToken: config.secret('scim_token'),
  thalamus: new Thalamus({ db: parts.intakeDb, keys: parts.keys, connectors }),
});

// The portal: files with a hash in their name stay in the browser, the page itself does not.
const portal = process.env.ENGRAM_PORTAL ?? new URL('../../portal/dist', import.meta.url).pathname;
if (existsSync(`${portal}/index.html`)) {
  const page = await readFile(`${portal}/index.html`, 'utf8');
  app.use('/assets/*', async (c, next) => {
    await next();
    if (c.res.ok) c.header('cache-control', 'public, max-age=31536000, immutable');
  });
  app.use('/*', serveStatic({ root: portal, index: 'none' }));
  app.get('/*', (c) => c.html(page, 200, { 'cache-control': 'no-cache' }));
}

const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) =>
  parts.log.info({ port }, 'web server ready'),
);
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    // Finish what is running, then stop.
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(async () => {
      await Promise.all([parts.db.close(), parts.directoryDb.close(), parts.intakeDb.close()]);
      process.exit(0);
    });
  });

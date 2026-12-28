import { mkdir, readFile } from 'node:fs/promises';
import { AxeBuilder } from '@axe-core/playwright';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { setupCode, testServer } from '../support/server.ts';

const port = 18100;
const url = `http://localhost:${port}`;
const dist = new URL('../../apps/portal/dist', import.meta.url).pathname;
const shots = process.env.SHOTS;
let s: Awaited<ReturnType<typeof testServer>>;
let web: ReturnType<typeof serve>;
let chrome: Browser;

beforeAll(async () => {
  s = await testServer(url);
  const page = await readFile(`${dist}/index.html`, 'utf8');
  s.app.use('/*', serveStatic({ root: dist, index: 'none' }));
  s.app.get('/*', (c) => c.html(page));
  web = serve({ fetch: s.app.fetch, port });
  chrome = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
  if (shots) await mkdir(shots, { recursive: true });
  await s.data.owner.query(
    `update barrier.setup_code set code_hash = sha256(convert_to(upper($1), 'UTF8'))`,
    [setupCode],
  );
}, 30_000);
afterAll(async () => {
  await chrome?.close();
  web?.close();
  await s?.stop();
});

async function open() {
  const context = await chrome.newContext({
    viewport: { width: 1360, height: 850 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  return page;
}
async function look(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  const found = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(found.violations.map((v) => `${name}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
}
async function enterCode(page: Page, email: string) {
  await expect.poll(() => s.mails.some((m) => m.to === email)).toBe(true);
  const mail = s.mails.splice(
    s.mails.findIndex((m) => m.to === email),
    1,
  )[0]!;
  await page.getByLabel('Code of six digits').fill(mail.text.match(/\d{6}/)![0]);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('the whole test sign-in, from the setup to an admin page', async () => {
  const ann = await open();
  await ann.goto(url);
  await ann.getByLabel('One-time code').fill(setupCode);
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByLabel('Which login does your company use?').selectOption('test');
  await ann.getByLabel('Who may sign in').fill('example.com, guest@elsewhere.com');
  await ann.getByLabel('Mail server', { exact: true }).fill('smtp.example.com');
  await look(ann, '30-test-login');
  await ann.getByLabel('Mail server', { exact: true }).fill('');
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByLabel('Email address').fill('ann@example.com');
  await ann.getByLabel('Your name').fill('Ann Example');
  await ann.getByLabel('New password').fill('a-long-test-password');
  await look(ann, '31-first-account');
  await ann.getByRole('button', { name: 'Continue' }).click();
  await enterCode(ann, 'ann@example.com');
  await ann.getByRole('heading', { name: /Hello Ann/ }).waitFor();
  await ann.getByText('This is a test installation').waitFor();
  await look(ann, '32-welcome');

  const bob = await open();
  await bob.goto(`${url}/facts`);
  await bob.getByRole('button', { name: 'New here, or forgot your password?' }).click();
  await bob.getByLabel('Email address').fill('bob@example.com');
  await bob.getByLabel('Your name').fill('Bob Example');
  await bob.getByLabel('New password').fill('a-long-test-password');
  await bob.getByRole('button', { name: 'Continue' }).click();
  await enterCode(bob, 'bob@example.com');
  await bob.getByRole('heading', { name: 'Facts' }).waitFor();

  // After half an hour, the admin part asks for both again and comes back to the same page.
  await s.data.owner.query('update barrier.session set strong_until = now()');
  await ann.goto(`${url}/sources`);
  await ann.getByRole('button', { name: 'Sign in again' }).click();
  await ann.getByLabel('Email address').fill('ann@example.com');
  await ann.getByLabel('Password').fill('not-the-password');
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByText('This address and password do not belong together').waitFor();
  await look(ann, '33-sign-in');
  await ann.getByLabel('Password').fill('a-long-test-password');
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByLabel('Code of six digits').waitFor();
  await look(ann, '34-code');
  await enterCode(ann, 'ann@example.com');
  await ann.getByText('No apps yet').waitFor();
  expect(new URL(ann.url()).pathname).toBe('/sources');
}, 60_000);

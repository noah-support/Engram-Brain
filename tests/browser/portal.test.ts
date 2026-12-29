import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { AxeBuilder } from '@axe-core/playwright';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { examples, sign } from '../../connectors/slack/src/examples.ts';
import slack from '../../connectors/slack/src/index.ts';
import { Database } from '../../packages/brainstem/src/index.ts';
import { type Model, Reader, Worker } from '../../packages/orchestrator/src/index.ts';
import { registry, syncAll } from '../../packages/senses/src/index.ts';
import { userUrl } from '../support/db.ts';
import { setupCode, testServer } from '../support/server.ts';

const port = 18099;
const url = `http://localhost:${port}`;
const dist = new URL('../../apps/portal/dist', import.meta.url).pathname;
const shots = process.env.SHOTS;
let s: Awaited<ReturnType<typeof testServer>>;
let web: ReturnType<typeof serve>;
let chrome: Browser;
const problems: string[] = [];

beforeAll(async () => {
  if (!existsSync(dist)) throw new Error('Build the portal first: pnpm --filter @mineness/portal build');
  s = await testServer(url);
  const page = await readFile(`${dist}/index.html`, 'utf8');
  s.app.use('/*', serveStatic({ root: dist, index: 'none' }));
  s.app.get('/*', (c) => c.html(page));
  web = serve({ fetch: s.app.fetch, port });
  chrome = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
  if (shots) await mkdir(shots, { recursive: true });
}, 30_000);
afterAll(async () => {
  await chrome?.close();
  web?.close();
  await s?.stop();
});

async function open(size = { width: 1360, height: 850 }): Promise<[BrowserContext, Page]> {
  const context = await chrome.newContext({ viewport: size, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 40[1349]/.test(m.text())) problems.push(m.text());
  });
  // Only a schema that someone may not see is allowed to be missing.
  page.on('response', (r) => {
    if (r.status() === 404 && r.url().startsWith(url) && !r.url().includes('/api/schemas/'))
      problems.push(`missing: ${r.url()}`);
  });
  return [context, page];
}
async function look(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  const found = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(found.violations.map((v) => `${name}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
}
const signIn = async (page: Page, who: string) => {
  await page.goto(`${url}/explore`);
  await page.getByRole('button', { name: 'Sign in with your company account' }).click();
  await page.getByRole('link', { name: who }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
};
const save2 = (page: Page) => page.getByRole('button', { name: 'Save' }).first().click();
const save = (page: Page) => page.getByRole('button', { name: 'Save' }).last().click();
const pick = async (page: Page, label: string, name: string) => {
  await page.getByLabel(label).last().fill(name);
  await page
    .getByRole('button', { name: new RegExp(name, 'i') })
    .last()
    .click();
};

test('from the one-time code to a colleague who reads an edited slot', async () => {
  const [, ann] = await open();
  await ann.goto(url);
  await ann.getByLabel('One-time code').fill(setupCode);
  await look(ann, '01-code');
  // The test code has small letters; real codes only have capitals.
  await s.data.owner.query(
    `update barrier.setup_code set code_hash = sha256(convert_to(upper($1), 'UTF8'))`,
    [setupCode],
  );
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByLabel('Which login does your company use?').selectOption('other');
  await ann.getByLabel('Address of the login').fill(s.company.url);
  await ann.getByLabel('Client ID').fill('engram');
  await ann.getByLabel('Client secret').fill('shh');
  await ann.getByLabel('Email domains of your company').fill('example.com');
  await look(ann, '02-login');
  await ann.getByRole('button', { name: 'Continue' }).click();
  await ann.getByRole('link', { name: 'ann' }).click();
  await ann.getByRole('heading', { name: /Hello Ann/ }).waitFor();

  const [, bob] = await open();
  await signIn(bob, 'bob');
  const [, cas] = await open();
  await signIn(cas, 'cas');
  await look(cas, '03-empty');

  await pick(ann, 'Someone who has signed in before', 'bob');
  await ann.getByRole('button', { name: 'Save' }).first().click();
  await ann.getByRole('listitem').filter({ hasText: 'Bob Example' }).waitFor();
  await ann.getByText('Done', { exact: true }).waitFor();
  await ann.getByLabel('Name of the region').fill('Sales');
  await save(ann);
  await ann.getByText('No owner yet').waitFor();
  await look(ann, '04-welcome');

  await ann.getByRole('link', { name: 'People and access' }).click();
  await ann.getByRole('button', { name: 'Sales' }).click();
  await pick(ann, 'Owner', 'cas');
  await look(ann, '05-region');
  await save2(ann);
  await ann.getByText('Done', { exact: true }).waitFor();
  // All steps are done, so they do not come back.
  await ann.goto(`${url}/explore`);
  await ann.waitForLoadState('networkidle');
  expect(ann.url()).toBe(`${url}/explore`);
  await ann.goto(`${url}/welcome`);
  await ann.getByRole('heading', { name: /all steps are done/ }).waitFor();
  await look(ann, '25-steps-done');
  // Ending a role asks first, and a role is added to the person who is already in the list.
  await ann.goto(`${url}/people?tab=admins`);
  await ann.getByRole('button', { name: 'End Connection admin for Bob Example' }).click();
  await look(ann, '26-sure');
  await ann.getByRole('button', { name: 'Cancel' }).click();
  await ann.getByRole('button', { name: 'End Connection admin for Bob Example' }).click();
  await ann.getByRole('button', { name: 'End role' }).click();
  await expect.poll(() => ann.getByRole('button', { name: /^End Connection admin/ }).count()).toBe(0);
  await ann.getByRole('button', { name: 'Name an admin' }).click();
  await ann.getByRole('textbox', { name: 'Person' }).click();
  await ann.getByRole('button', { name: /cas@example/ }).waitFor();
  expect(await ann.getByRole('button', { name: /bob@example/ }).count()).toBe(0);
  await ann.keyboard.press('Escape');
  await ann.getByRole('button', { name: 'Add a role for Bob Example' }).click();
  expect(await ann.getByRole('checkbox', { name: /System admin/ }).isChecked()).toBe(true);
  expect(await ann.getByRole('checkbox', { name: /System admin/ }).isDisabled()).toBe(true);
  await ann.getByRole('checkbox', { name: /Connection admin/ }).check();
  await look(ann, '27-roles');
  await save(ann);
  await ann.getByRole('button', { name: 'End Connection admin for Bob Example' }).waitFor();

  // Bob is an ordinary admin: he cannot make himself owner, sees that it waits, and Ann decides on each request apart.
  await ann.keyboard.press('Escape');
  for (const name of ['Legal', 'Support']) {
    await bob.goto(`${url}/people`);
    await bob.getByRole('button', { name: 'New region' }).click();
    await bob.getByLabel('Name', { exact: true }).fill(name);
    await save(bob);
    await bob.getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await pick(bob, 'Owner', 'bob');
    await bob.getByLabel('Stand-in (optional)').fill('bob');
    await bob.getByText('Nobody with this name').waitFor();
    await bob.getByLabel('Stand-in (optional)').fill('');
    await bob.getByText('Someone other than the owner.').click();
    await save2(bob);
    await bob.getByText('Not done yet').waitFor();
    await bob.getByText('Bob Example as owner').waitFor();
    await bob.getByText(/Ann Example can approve it/).waitFor();
  }
  await look(bob, '24-waits');
  await ann.goto(`${url}/people?tab=requests`);
  await ann.getByRole('button', { name: 'Requests (2)' }).waitFor();
  await look(ann, '06-requests');
  let go = () => {};
  const held = new Promise<void>((done) => {
    go = done;
  });
  await ann.route('**/api/approvals/*', async (r) => {
    await held;
    await r.continue();
  });
  await ann.getByRole('button', { name: 'Approve' }).first().click();
  await expect.poll(() => ann.locator('button:disabled').count()).toBe(1);
  go();
  await ann.getByRole('button', { name: 'Requests (1)' }).waitFor();
  await ann.unroute('**/api/approvals/*');
  await ann.getByRole('button', { name: 'Refuse' }).click();
  await ann.getByText('Nothing waits for you.').waitFor();

  await cas.reload();
  await cas.getByRole('link', { name: 'Explore' }).click();
  await cas.getByRole('button', { name: 'New schema' }).click();
  await cas.getByLabel('Name', { exact: true }).fill('Approving a discount');
  await cas.getByLabel('When does someone need this?').fill('Before you promise a client a lower price');
  await save(cas);
  await cas.getByRole('button', { name: 'Add a part' }).click();
  await save(cas);
  await cas.getByRole('button', { name: 'Edit' }).click();
  await cas
    .getByRole('textbox', { name: 'Knowledge' })
    .fill(
      'A discount above **10%** needs a yes from Cas.\n\n- Write down why\n- Tell the client within a day\n\n<img src=x onerror=alert(1)> [bad](javascript:alert(1))',
    );
  await cas.getByRole('button', { name: 'Save' }).click();
  await cas.getByText('needs a yes from Cas').waitFor();
  expect(await cas.locator('.prose img').count()).toBe(0);
  expect(await cas.locator('.prose a').getAttribute('href')).not.toContain('javascript');
  await look(cas, '07-schema');
  const address = cas.url();

  const [, eve] = await open({ width: 390, height: 800 });
  await signIn(eve, 'eve');
  await eve.goto(address);
  await eve.getByText('This does not exist or is not included').waitFor();
  await cas.getByRole('link', { name: 'People and access' }).click();
  await cas.getByRole('button', { name: 'Sales' }).click();
  await pick(cas, 'Person', 'eve');
  await save(cas);
  await cas.getByRole('listitem').filter({ hasText: 'Can read' }).waitFor();
  await eve.reload();
  await eve.getByText('needs a yes from Cas').waitFor();
  await look(eve, '08-phone');
  await eve.getByRole('button', { name: 'Suggest a change' }).click();
  await eve.getByRole('textbox', { name: 'Knowledge' }).fill('A discount above 15% needs a yes from Cas.');
  await eve.getByRole('button', { name: 'Send suggestion' }).click();
  await eve.getByText('Your suggestion, waiting for the owner').waitFor();
  await cas.goto(address);
  await cas.getByRole('button', { name: 'Accept' }).click();
  await cas.getByText('above 15%').waitFor();
  await cas.getByRole('button', { name: 'History' }).click();
  await cas.getByText('Version 3').waitFor();
  await look(cas, '09-history');
  await cas.keyboard.press('Escape');

  // An admin sees the region, but not what is in it.
  await ann.goto(address);
  await ann.getByText('This does not exist or is not included').waitFor();

  await cas.getByRole('link', { name: 'Types' }).click();
  await cas.getByRole('button', { name: /^Client/ }).click();
  await cas.getByText('Bank account').waitFor();
  await look(cas, '10-types');
  await cas.goto(`${url}/dashboard`);
  await cas.getByText('Written parts').waitFor();
  await look(cas, '11-dashboard');
  await cas.getByRole('link', { name: 'Cas Example' }).click();
  await cas.getByText('This device').waitFor();
  await cas.getByLabel('Colours').selectOption('dark');
  await look(cas, '12-account-dark');

  await bob.goto(`${url}/sources`);
  await bob.getByRole('button', { name: 'Sign in again' }).click();
  await bob.getByRole('link', { name: 'bob' }).click();
  await bob.getByText('No apps yet').waitFor();
  await bob.getByRole('button', { name: 'Connect an app' }).click();
  await bob.getByLabel('Bot token').fill('xoxb-1');
  await bob.getByLabel('Signing secret').fill('abc-abc-abc');
  await look(bob, '13-connect');
  await save(bob);
  await bob.getByText('Waits for a second admin').waitFor();
  await look(bob, '14-sources');
  await ann.goto(`${url}/people`);
  await ann.getByRole('button', { name: 'Requests (1)' }).click();
  await ann.getByRole('button', { name: 'Approve' }).click();
  await bob.reload();
  await bob.getByText('Works', { exact: true }).waitFor();

  // Choose the AI models.
  await bob.getByRole('button', { name: /^OpenAI/ }).click();
  await bob.getByLabel('API key').fill('invented-key');
  await look(bob, '21-ai-provider');
  await save(bob);
  await bob.getByText('Saved. A second admin has to approve it.').waitFor();
  await ann.goto(`${url}/people`);
  await ann.getByRole('button', { name: 'Requests (1)' }).click();
  await ann.getByRole('button', { name: 'Approve' }).click();
  await ann.getByText('Nothing waits for you.').waitFor();
  await bob.reload();
  await bob.getByText('Connected', { exact: true }).waitFor();
  await look(bob, '22-ai-models');
  await bob.getByRole('button', { name: /^OpenAI/ }).click();
  await bob.getByText('Connected by').waitFor();
  expect(await bob.getByLabel('API key').count()).toBe(0);
  await look(bob, '28-ai-connected');
  await bob.keyboard.press('Escape');
  await bob.getByRole('button', { name: /^Read messages/ }).click();
  await bob.getByLabel('Model', { exact: true }).fill('some-model');
  await look(bob, '23-ai-work');
  await bob.keyboard.press('Escape');

  // Link a channel, and read a message from it.
  const db = new Database(userUrl('engram_orchestrator', s.data.name), { max: 4 });
  const secret = JSON.stringify({ botToken: 'xoxb-1', signingSecret: 'abc-abc-abc' });
  const sync = () =>
    syncAll({ db, keys: s.keys, connectors: registry([slack]), fetcher: examples.app }, (_, e) => {
      throw e;
    });
  await sync();
  await bob.goto(`${url}/sources`);
  await bob.getByRole('button', { name: 'Slack', exact: false }).first().click();
  await bob.getByLabel('Which one').selectOption({ label: 'project-nova' });
  await bob.getByLabel('Region').selectOption({ label: 'Sales' });
  await look(bob, '16-link');
  await save(bob);
  await bob.getByText('The owner of the region has to agree').waitFor();
  await cas.goto(`${url}/people`);
  await cas.getByRole('button', { name: 'Requests (1)' }).click();
  await cas.getByRole('button', { name: 'Approve' }).click();
  await cas.getByText('Nothing waits for you.').waitFor();
  await sync();
  const text = 'The go-live of Nova is 14 March 2027. password: Winter-Fox-88';
  const sample = examples.request('message', { now: new Date(), text });
  const { signingSecret } = JSON.parse(secret);
  await fetch(`${url}/hooks/slack`, {
    method: 'POST',
    headers: sign(sample.body, new Date(), signingSecret),
    body: sample.body,
  }).then((r) => expect(r.status).toBe(200));
  await s.data.owner.query(`update senses.job set run_after = now()`);
  const model: Model = {
    version: 'pretend',
    ask: async (q) => {
      const quote = 'The go-live of Nova is 14 March 2027';
      const fact = {
        quote,
        content: quote,
        type: 'Project',
        name: 'Nova',
        attribute: 'Go-live date',
        new_attribute: null,
        value: '2027-03-14',
        judges_a_person: false,
        sure: true,
      };
      return q.schema.parse({ facts: q.input.includes(quote) ? [fact] : [] });
    },
  };
  const worker = new Worker({
    db,
    reader: new Reader({ db, model }),
    failed: (_, e) => problems.push(e.message),
  });
  await worker.step();
  await worker.idle();
  await db.close();
  await cas.getByRole('link', { name: 'Facts' }).click();
  await cas.getByLabel(/Search by word/).fill('nova');
  await cas.getByRole('button', { name: /The go-live of Nova/ }).click();
  await cas.getByText('Where this comes from').waitFor();
  expect(await cas.getByRole('link', { name: 'Open in the app' }).getAttribute('href')).toBe(
    'https://example.slack.com/archives/COPEN/p1798700000000100',
  );
  await look(cas, '17-fact');
  await cas.getByRole('link', { name: 'Everything about Nova' }).click();
  await cas.getByRole('heading', { name: 'Nova', exact: true }).waitFor();
  await look(cas, '18-about');
  await cas.goto(`${url}/account`);
  await cas.getByText('Someone posted a password').waitFor();
  await look(cas, '19-news');
  await cas.getByRole('button', { name: 'Mark as read' }).click();
  await expect.poll(() => cas.getByText('New', { exact: true }).count()).toBe(0);
  expect(await cas.getByRole('button', { name: 'Mark as read' }).count()).toBe(0);
  await eve.goto(`${url}/facts`);
  await eve.getByText('The go-live of Nova').waitFor();
  await look(eve, '20-facts-phone');

  await bob.goto(`${url}/status`);
  await look(bob, '15-status');
  expect(problems).toEqual([]);
}, 60_000);

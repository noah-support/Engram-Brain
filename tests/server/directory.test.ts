import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  type Directory,
  googleDirectory,
  microsoftDirectory,
  syncDirectory,
} from '../../packages/barrier/src/index.ts';
import { testServer } from '../support/server.ts';

let s: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
  s = await testServer();
});
afterAll(() => s.stop());
const person = (n: number, active = true) => ({
  ref: `google:${n}`,
  email: `p${n}@example.com`,
  name: `P${n}`,
  active,
});
const fixed = (
  people: ReturnType<typeof person>[],
  groups: Awaited<ReturnType<Directory['groups']>> = [],
): Directory => ({ people: async () => people, groups: async () => groups });
const active = () =>
  s.data.one(`select count(*) from barrier.principal where status = 'active' and type = 'user'`).then(Number);

test('people and groups follow the directory, and who left is blocked', async () => {
  const all = Array.from({ length: 40 }, (_, i) => person(i));
  expect(
    await syncDirectory(
      s.directoryDb,
      fixed(all, [{ ref: 'google:g', name: 'Sales', members: ['google:1', 'google:2', 'google:999'] }]),
    ),
  ).toEqual({ people: 40, groups: 1, blocked: 0 });
  expect(
    Number(
      await s.data.one(
        `select count(*) from barrier.principal_role pr join barrier.role r on r.id = pr.role_id where r.name = 'Sales'`,
      ),
    ),
  ).toBe(2);
  expect((await syncDirectory(s.directoryDb, fixed(all.slice(2)))).blocked).toBe(2);
  expect(await active()).toBe(38);
  expect(Number(await s.data.one(`select count(*) from barrier.role where kind = 'group'`))).toBe(0);
});
test('a half or empty answer locks nobody out', async () => {
  await expect(syncDirectory(s.directoryDb, fixed([person(2), person(3)]))).rejects.toThrow(
    /suddenly misses/,
  );
  await expect(syncDirectory(s.directoryDb, fixed([]))).rejects.toThrow(/no people/);
  expect(await active()).toBe(38);
});
test('Google and Microsoft are read page by page', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const fake = (answers: [RegExp, unknown][]) =>
    (async (url: string) => {
      const hit = answers.find(([r]) => r.test(url));
      return hit ? Response.json(hit[1]) : new Response('', { status: 404 });
    }) as unknown as typeof fetch;
  const g = googleDirectory({
    key: JSON.stringify({ client_email: 'a', private_key: privateKey }),
    actAs: 'x',
    fetch: fake([
      [/token$/, { access_token: 't', expires_in: 3600 }],
      [/users.*pageToken=2/, { users: [{ id: '2', primaryEmail: 'b@example.com', suspended: true }] }],
      [
        /users/,
        { users: [{ id: '1', primaryEmail: 'a@example.com', name: { fullName: 'A' } }], nextPageToken: '2' },
      ],
      [
        /members/,
        {
          members: [
            { id: '1', type: 'USER' },
            { id: '9', type: 'GROUP' },
          ],
        },
      ],
      [/groups/, { groups: [{ id: 'g', name: 'G' }] }],
    ]),
  });
  expect((await g.people()).map((p) => p.active)).toEqual([true, false]);
  expect(await g.groups()).toEqual([{ ref: 'google:g', name: 'G', members: ['google:1'] }]);
  const m = microsoftDirectory({
    tenant: 't',
    clientId: 'c',
    secret: 's',
    fetch: fake([
      [/token$/, { access_token: 't', expires_in: 3600 }],
      [
        /skip=1/,
        {
          value: [
            {
              id: '2',
              displayName: 'Guest',
              userPrincipalName: 'g@x',
              accountEnabled: true,
              userType: 'Guest',
            },
          ],
        },
      ],
      [
        /users\?/,
        {
          value: [{ id: '1', displayName: 'A', mail: 'a@example.com', accountEnabled: true }],
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?skip=1',
        },
      ],
    ]),
  });
  expect(await m.people()).toEqual([{ ref: 'microsoft:1', email: 'a@example.com', name: 'A', active: true }]);
});

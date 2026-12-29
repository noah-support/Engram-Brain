// The same tests for every connector. A folder in "connectors" is found by itself.
import { readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  type Change,
  type Connector,
  type Examples,
  guideVersion,
  NoAccess,
  Refused,
} from '../../packages/connector-kit/src/index.ts';

const folder = new URL('../../connectors/', import.meta.url);
async function all<T>(pages: AsyncIterable<T[]>) {
  const list: T[] = [];
  for await (const page of pages) list.push(...page);
  return list;
}
const now = new Date('2026-12-28T10:00:00Z');

for (const system of readdirSync(folder)) {
  const connector: Connector = (await import(`${folder}${system}/src/index.ts`)).default;
  const { examples }: { examples: Examples } = await import(`${folder}${system}/src/examples.ts`);
  const secret = connector.secret.parse(JSON.parse(examples.secret));
  const receive = (what: Parameters<Examples['request']>[0], text?: string) => {
    const r = examples.request(what, { now, text });
    return connector.receive({ headers: new Headers(r.headers), body: r.body, now }, secret).changes;
  };
  const item = (changes: Change[]) => {
    const found = changes.find((c) => c.type === 'item');
    if (!found) throw new Error('No item');
    return found.item;
  };
  const app = connector.open(secret, examples.app);

  describe(system, () => {
    test('describes itself', () => {
      expect(connector.system).toBe(system);
      expect(connector.guideVersion).toBe(guideVersion);
      expect(Object.keys(connector.recordTypes).length).toBeGreaterThan(0);
    });
    test('refuses a wrong signature, a changed body, an old request and no signature', () => {
      const good = examples.request('message', { now });
      const refuse = (headers: Record<string, string>, body = good.body, at = now) =>
        expect(() => connector.receive({ headers: new Headers(headers), body, now: at }, secret)).toThrow(
          Refused,
        );
      refuse({});
      refuse(good.headers, good.body.replace('14 March', '15 March'));
      refuse(good.headers, good.body, new Date(now.getTime() + 6 * 60_000));
      refuse(good.headers, good.body, new Date(now.getTime() - 6 * 60_000));
      for (const name of Object.keys(good.headers).filter((n) => /signature/.test(n)))
        for (const bad of [
          '',
          'x',
          `${good.headers[name]!.slice(0, -1)}${good.headers[name]!.endsWith('0') ? 1 : 0}`,
        ])
          refuse({ ...good.headers, [name]: bad });
    });
    test('a message has everything Mineness needs', () => {
      const m = item(receive('message', 'The go-live is 14 March.'));
      expect(m.text).toBe('The go-live is 14 March.');
      expect(m.space).toBe(examples.openSpace);
      expect(connector.recordTypes[m.recordType]).toBeTruthy();
      expect(m.changedBy).toBe('person');
      expect(m.author).toBeTruthy();
      expect(m.path).toMatch(/^\/[^/]/);
      expect(Number.isNaN(m.occurredAt.getTime())).toBe(false);
    });
    test('an edit is a later version of the same item', () => {
      const [first, second] = [item(receive('message')), item(receive('edited'))];
      expect(second.externalRef).toBe(first.externalRef);
      expect(second.version > first.version).toBe(true);
    });
    test('a deletion names the same item', () => {
      expect(receive('removed')).toContainEqual({
        type: 'removed',
        externalRef: item(receive('message')).externalRef,
      });
    });
    test('a reply belongs to the same conversation', () => {
      const [first, reply] = [item(receive('message')), item(receive('reply'))];
      expect(reply.contextRef).toBe(first.contextRef);
      expect(reply.externalRef).not.toBe(first.externalRef);
    });
    test('a bot is not a person, and noise is only counted', () => {
      const bot = receive('by a bot');
      expect(
        bot.every((c) => c.type === 'noise' || (c.type === 'item' && c.item.changedBy !== 'person')),
      ).toBe(true);
      expect(receive('noise').map((c) => c.type)).toEqual(['noise']);
    });
    test('reads people, spaces, members and the whole history', async () => {
      expect((await app.check()).address).toMatch(/^https:\/\/[^/]+$/);
      const people = await all(app.people());
      expect(people.length).toBeGreaterThan(0);
      const spaces = await all(app.spaces());
      expect(spaces.find((s) => s.ref === examples.openSpace)?.isPrivate).toBe(false);
      expect(spaces.find((s) => s.ref === examples.privateSpace)?.isPrivate).toBe(true);
      const members = await app.members(examples.privateSpace);
      expect(people.map((p) => p.ref)).toEqual(expect.arrayContaining(members));
      const refs: string[] = [];
      let place: string | undefined;
      let pages = 0;
      do {
        const page = await app.history(examples.openSpace, new Date(0), place);
        refs.push(...page.changes.flatMap((c) => (c.type === 'item' ? [c.item.externalRef] : [])));
        place = page.next;
      } while (place && ++pages < 20);
      expect(pages).toBeGreaterThan(0);
      expect(place).toBeUndefined();
      expect(new Set(refs).size).toBe(refs.length);
      expect(refs.length).toBeGreaterThan(1);
    });
    test('only reads, and only from one address', async () => {
      const calls: [string, string][] = [];
      const watched = connector.open(secret, (input, init) => {
        calls.push([init?.method ?? 'GET', new URL(String(input)).origin]);
        return examples.app(input, init);
      });
      await watched.check();
      await watched.members(examples.privateSpace);
      expect(calls.every(([method]) => method === 'GET')).toBe(true);
      expect(new Set(calls.map((c) => c[1])).size).toBe(1);
    });
    test('waits when the app says so, and notices a key that stopped working', async () => {
      const answer = (status: number, headers = {}) =>
        connector.open(secret, async () => new Response('{}', { status, headers })).check();
      await expect(answer(429, { 'retry-after': '7' })).rejects.toMatchObject({ seconds: 7 });
      await expect(answer(401)).rejects.toThrow(NoAccess);
      await expect(answer(500)).rejects.toThrow();
    });
  });
}

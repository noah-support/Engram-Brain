// Invented data for the standard tests.
import { createHmac } from 'node:crypto';
import type { Examples } from '@mineness/connector-kit';

const signingKey = 'invented-signing-key';
const note = (more: object) => ({
  id: 'n1',
  folder: 'f-open',
  author: 'p-ann',
  text: 'An invented note',
  created: '2026-12-01T10:00:00.000Z',
  changed: '2026-12-01T10:00:00.000Z',
  ...more,
});
const answers: Record<string, (q: URLSearchParams) => unknown> = {
  account: () => ({ address: 'https://example.com' }),
  people: () => [
    { id: 'p-ann', name: 'Ann Example', email: 'ann@example.com', robot: false },
    { id: 'p-bob', name: 'Bob Example', email: 'bob@example.com', robot: false },
  ],
  folders: () => [
    { id: 'f-open', name: 'Everyone', private: false },
    { id: 'f-private', name: 'Board', private: true },
  ],
  members: () => [{ id: 'p-ann' }],
  notes: (q) =>
    q.get('page')
      ? { notes: [note({ id: 'h2', text: 'The second old note' })] }
      : { notes: [note({ id: 'h1', text: 'The first old note' })], next: '2' },
};

export const examples: Examples = {
  secret: JSON.stringify({ apiKey: 'invented', signingKey }),
  openSpace: 'f-open',
  privateSpace: 'f-private',
  request(what, { now, text = 'The go-live for Nova is now 14 March.' }) {
    const event = {
      message: { event: 'note.saved', note: note({ text }) },
      edited: { event: 'note.saved', note: note({ text, changed: '2026-12-01T11:00:00.000Z' }) },
      removed: { event: 'note.deleted', id: 'n1' },
      reply: { event: 'note.saved', note: note({ id: 'n2', author: 'p-bob', answers: 'n1', text }) },
      'by a bot': { event: 'note.saved', note: note({ id: 'n3', automatic: true, text }) },
      noise: { event: 'note.saved', note: note({ id: 'n4', text: '👍' }) },
    }[what];
    const body = JSON.stringify(event);
    const at = String(Math.floor(now.getTime() / 1000));
    const signature = createHmac('sha256', signingKey).update(`${at}.${body}`).digest('hex');
    return { headers: { 'x-example-timestamp': at, 'x-example-signature': signature }, body };
  },
  app: async (input) => {
    const url = new URL(String(input));
    const answer = answers[url.pathname.slice(1)];
    return answer ? Response.json(answer(url.searchParams)) : new Response(null, { status: 404 });
  },
};

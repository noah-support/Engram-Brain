// The template. "pnpm new-connector <name>" copies this folder. It works with an app that does not exist,
// so that the standard tests pass from the first minute. Replace it step by step with the real app.
import {
  type Change,
  type Connector,
  checkSignature,
  hasWords,
  type Person,
  reader,
  type Space,
} from '@mineness/connector-kit';
import { z } from 'zod';

/** One record as the app sends it. Check everything that comes from outside. */
const Note = z.object({
  id: z.string(),
  folder: z.string(),
  author: z.string(),
  automatic: z.boolean().default(false),
  text: z.string(),
  answers: z.string().optional(),
  created: z.iso.datetime(),
  changed: z.iso.datetime(),
});
const Event = z.discriminatedUnion('event', [
  z.object({ event: z.literal('note.saved'), note: Note }),
  z.object({ event: z.literal('note.deleted'), id: z.string() }),
]);

function translate(note: z.infer<typeof Note>): Change {
  if (note.automatic) return { type: 'noise', reason: 'bot' };
  if (!hasWords(note.text)) return { type: 'noise', reason: 'no_words' };
  return {
    type: 'item',
    item: {
      recordType: 'note',
      externalRef: note.id,
      version: note.changed,
      space: note.folder,
      contextRef: note.answers ?? note.id,
      author: note.author,
      changedBy: 'person',
      text: note.text,
      occurredAt: new Date(note.created),
      path: `/notes/${encodeURIComponent(note.id)}`,
    },
  };
}

export const example: Connector<{ apiKey: string; signingKey: string }> = {
  system: 'example',
  name: 'Example app',
  guideVersion: 1,
  secret: z.object({ apiKey: z.string().min(1), signingKey: z.string().min(1) }),
  recordTypes: { note: { rank: 'message', lane: 'batch' } },

  receive(request, secret) {
    const timestamp = request.headers.get('x-example-timestamp');
    checkSignature({
      key: secret.signingKey,
      signed: `${timestamp}.${request.body}`,
      signature: request.headers.get('x-example-signature'),
      timestamp,
      now: request.now,
    });
    const event = Event.parse(JSON.parse(request.body));
    if (event.event === 'note.deleted') return { changes: [{ type: 'removed', externalRef: event.id }] };
    return { changes: [translate(event.note)] };
  },

  open(secret, fetcher) {
    const get = reader({
      base: 'https://api.example.com/',
      headers: { authorization: `Bearer ${secret.apiKey}` },
      perMinute: 60,
      fetcher,
    });
    return {
      check: async () => ({ address: (await get('account')).address }),
      async *people() {
        yield (await get('people')).map(
          (p: any): Person => ({ ref: p.id, name: p.name, email: p.email, isBot: p.robot }),
        );
      },
      async *spaces() {
        yield (await get('folders')).map(
          (f: any): Space => ({ ref: f.id, name: f.name, isPrivate: f.private }),
        );
      },
      members: async (space) => (await get('members', { folder: space })).map((p: any) => p.id),
      async history(space, since, place) {
        const page = await get('notes', { folder: space, since: since.toISOString(), page: place });
        return { changes: page.notes.map((n: unknown) => translate(Note.parse(n))), next: page.next };
      },
    };
  },
};
export default example;

import {
  type Change,
  type Connector,
  checkSignature,
  hasWords,
  type Item,
  NoAccess,
  type Person,
  reader,
  type Space,
  Wait,
} from '@mineness/connector-kit';
import { z } from 'zod';
import { manifest } from './manifest.ts';

const Message = z.object({
  type: z.literal('message'),
  subtype: z.string().optional(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  text: z.string().optional(),
  ts: z.string(),
  thread_ts: z.string().optional(),
  edited: z.object({ ts: z.string() }).optional(),
  reply_count: z.number().optional(),
  latest_reply: z.string().optional(),
});
type Message = z.infer<typeof Message>;
const Envelope = z.object({
  type: z.string(),
  minute_rate_limited: z.number().optional(),
  event: z
    .looseObject({
      type: z.string(),
      channel: z.unknown().optional(),
      channel_type: z.string().optional(),
      subtype: z.string().optional(),
    })
    .optional(),
});

// Messages about the channel itself, such as "has joined the channel".
const kept = new Set([undefined, 'thread_broadcast', 'me_message', 'file_share']);
const accessEvents = new Set([
  'member_joined_channel',
  'member_left_channel',
  'channel_archive',
  'channel_deleted',
  'channel_created',
  'channel_rename',
  'channel_unarchive',
  'group_archive',
  'group_deleted',
  'group_rename',
  'group_left',
  'channel_left',
  'team_join',
  'user_change',
]);
const date = (ts: string) => new Date(Number(ts) * 1000);

function translate(channel: string, m: Message, isPrivate = false): Change {
  if (m.bot_id || m.subtype === 'bot_message') return { type: 'noise', reason: 'bot' };
  if (!kept.has(m.subtype) || !m.user) return { type: 'noise', reason: 'system_message' };
  // Slack writes &, < and > as codes. Links and mentions keep their < and >.
  const text = (m.text ?? '')
    .replace(/<@([A-Z0-9]+)\|[^>]*>/g, '<@$1>')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .trim();
  if (!hasWords(text)) return { type: 'noise', reason: 'no_words' };
  const thread = m.thread_ts ?? m.ts;
  const item: Item = {
    recordType: 'message',
    externalRef: `${channel}:${m.ts}`,
    version: m.edited?.ts ?? m.ts,
    space: channel,
    isPrivate,
    contextRef: `${channel}:${thread}`,
    author: m.user,
    changedBy: 'person',
    text,
    occurredAt: date(m.ts),
    path: `/archives/${channel}/p${m.ts.replace('.', '')}${thread === m.ts ? '' : `?thread_ts=${thread}&cid=${channel}`}`,
  };
  return { type: 'item', item };
}

export const slack: Connector<{ botToken: string; signingSecret: string }> = {
  system: 'slack',
  name: 'Slack',
  guideVersion: 1,
  secret: z.object({
    botToken: z.string().startsWith('xoxb-', 'The bot token starts with xoxb-'),
    signingSecret: z.string().min(8, 'The signing secret is not complete'),
  }),
  recordTypes: { message: { rank: 'message', lane: 'batch' } },

  manifest: (url) => JSON.stringify(manifest(url), null, 2),

  greeting(request) {
    try {
      const body = JSON.parse(request.body);
      if (body.type === 'url_verification' && /^[\w-]{1,200}$/.test(body.challenge)) return body.challenge;
    } catch {}
    return undefined;
  },

  receive(request, secret) {
    const timestamp = request.headers.get('x-slack-request-timestamp');
    checkSignature({
      key: secret.signingSecret,
      signed: `v0:${timestamp}:${request.body}`,
      signature: request.headers.get('x-slack-signature'),
      timestamp,
      now: request.now,
    });
    const envelope = Envelope.parse(JSON.parse(request.body));
    if (envelope.type === 'app_rate_limited')
      return {
        changes: [{ type: 'missed', since: new Date((envelope.minute_rate_limited ?? 0) * 1000 - 60_000) }],
      };
    const event = envelope.event;
    if (!event) return { changes: [] };
    if (accessEvents.has(event.type)) return { changes: [{ type: 'access' }] };
    if (event.type !== 'message' || typeof event.channel !== 'string') return { changes: [] };
    // Direct and group messages stay out. The app has no right to them, and this makes sure of it.
    if (event.channel_type !== 'channel' && event.channel_type !== 'group')
      return { changes: [{ type: 'noise', reason: 'direct_message' }] };
    const isPrivate = event.channel_type === 'group';
    if (event.subtype === 'message_deleted')
      return {
        changes: [{ type: 'removed', externalRef: `${event.channel}:${z.string().parse(event.deleted_ts)}` }],
      };
    if (event.subtype === 'message_changed') {
      const now = Message.parse(event.message);
      // Slack also sends this when someone replies or a link gets a preview.
      if (now.subtype === 'tombstone')
        return { changes: [{ type: 'removed', externalRef: `${event.channel}:${now.ts}` }] };
      if (!now.edited) return { changes: [] };
      const change = translate(event.channel, now, isPrivate);
      // Edited until nothing was left: what it said before has to go.
      return {
        changes:
          change.type === 'item'
            ? [change]
            : [change, { type: 'removed', externalRef: `${event.channel}:${now.ts}` }],
      };
    }
    return { changes: [translate(event.channel, Message.parse(event), isPrivate)] };
  },

  open(secret, fetcher) {
    const get = reader({
      base: 'https://slack.com/api/',
      headers: { authorization: `Bearer ${secret.botToken}` },
      perMinute: 45,
      fetcher,
    });
    async function call(method: string, query: Record<string, string | number | undefined> = {}) {
      const answer = await get(method, query);
      if (answer.ok) return answer;
      if (answer.error === 'ratelimited') throw new Wait(60);
      if (/auth|token|scope|account_inactive|not_in_channel|channel_not_found/.test(answer.error))
        throw new NoAccess(answer.error);
      throw new Error(`Slack answered: ${answer.error}`);
    }
    async function* pages(method: string, query: Record<string, string | number | undefined>) {
      let cursor: string | undefined;
      do {
        const page = await call(method, { ...query, limit: 200, cursor });
        yield page;
        cursor = page.response_metadata?.next_cursor || undefined;
      } while (cursor);
    }
    return {
      async check() {
        return { address: String((await call('auth.test')).url).replace(/\/$/, '') };
      },
      async *people() {
        for await (const page of pages('users.list', {}))
          yield page.members
            .filter((m: any) => !m.deleted)
            .map(
              (m: any): Person => ({
                ref: m.id,
                name: m.profile?.real_name || m.real_name || m.name,
                email: m.profile?.email,
                isBot: !!m.is_bot || m.id === 'USLACKBOT',
              }),
            );
      },
      async *spaces() {
        // Private channels only show up when a member added the app.
        for await (const page of pages('conversations.list', {
          types: 'public_channel,private_channel',
          exclude_archived: 'true',
        }))
          yield page.channels.map(
            (c: any): Space => ({ ref: c.id, name: c.name, isPrivate: !!c.is_private }),
          );
      },
      async members(space) {
        const all: string[] = [];
        for await (const page of pages('conversations.members', { channel: space }))
          all.push(...page.members);
        return all;
      },
      async history(space, since, place) {
        const oldest = String(since.getTime() / 1000);
        // "thread" places are the replies to one message. The rest of the page follows after them.
        const [cursor, ...threads] = place ? (JSON.parse(place) as string[]) : [''];
        if (threads.length) {
          const thread = threads[0]!;
          const [ts, more] = thread.split('|');
          const page = await call('conversations.replies', {
            channel: space,
            ts,
            oldest,
            limit: 200,
            cursor: more,
          });
          const again = page.response_metadata?.next_cursor;
          const left = [cursor!, ...(again ? [`${ts}|${again}`] : []), ...threads.slice(1)];
          return {
            changes: page.messages
              .filter((m: Message) => m.ts !== ts)
              .map((m: unknown) => translate(space, Message.parse(m))),
            next: left.length > 1 || cursor ? JSON.stringify(left) : undefined,
          };
        }
        const page = await call('conversations.history', {
          channel: space,
          oldest,
          limit: 200,
          cursor: cursor || undefined,
        });
        const messages: Message[] = page.messages.map((m: unknown) => Message.parse(m));
        const next = page.response_metadata?.next_cursor ?? '';
        const parents = messages.filter((m) => m.reply_count).map((m) => m.ts);
        return {
          changes: messages.map((m) => translate(space, m)),
          next: next || parents.length ? JSON.stringify([next, ...parents]) : undefined,
        };
      },
    };
  },
};
export default slack;

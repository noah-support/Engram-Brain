// Invented data for the standard tests.
import { createHmac } from 'node:crypto';
import type { Examples } from '@mineness/connector-kit';

const signingSecret = 'invented-signing-secret';
export const sign = (body: string, now: Date, key = signingSecret) => {
  const at = String(Math.floor(now.getTime() / 1000));
  return {
    'content-type': 'application/json',
    'x-slack-request-timestamp': at,
    'x-slack-signature': `v0=${createHmac('sha256', key).update(`v0:${at}:${body}`).digest('hex')}`,
  };
};
const ts = '1798700000.000100';
const events = (text: string): Record<string, object> => ({
  message: { type: 'message', user: 'UANN', text, ts },
  edited: {
    type: 'message',
    subtype: 'message_changed',
    message: { type: 'message', user: 'UANN', text, ts, edited: { user: 'UANN', ts: '1798700050.000000' } },
  },
  removed: { type: 'message', subtype: 'message_deleted', deleted_ts: ts },
  reply: { type: 'message', user: 'UBOB', text, ts: '1798700100.000200', thread_ts: ts },
  'by a bot': { type: 'message', subtype: 'bot_message', bot_id: 'B1', text, ts: '1798700200.000300' },
  noise: { type: 'message', user: 'UANN', text: ':tada: :tada:', ts: '1798700300.000400' },
});

const members = [
  { id: 'UANN', name: 'ann', profile: { real_name: 'Ann Example', email: 'ann@example.com' } },
  { id: 'UBOB', name: 'bob', profile: { real_name: 'Bob Example', email: 'bob@example.com' } },
  { id: 'UEXT', name: 'eve', profile: { real_name: 'Eve Elsewhere', email: 'eve@elsewhere.example' } },
  { id: 'UBOT', name: 'helper', is_bot: true, profile: { real_name: 'Helper' } },
];
const old = (n: number, more: object = {}) => ({
  type: 'message',
  user: 'UANN',
  text: `Old message number ${n}`,
  ts: `17986000${String(n).padStart(2, '0')}.000100`,
  ...more,
});
const answers: Record<string, (q: URLSearchParams) => object> = {
  'auth.test': () => ({ url: 'https://example.slack.com/' }),
  'users.list': (q) =>
    q.get('cursor')
      ? { members: members.slice(2) }
      : { members: members.slice(0, 2), response_metadata: { next_cursor: 'p2' } },
  'conversations.list': () => ({
    channels: [
      { id: 'COPEN', name: 'project-nova', is_private: false },
      { id: 'CPRIV', name: 'board', is_private: true },
    ],
  }),
  'conversations.members': () => ({ members: ['UANN'] }),
  'conversations.history': (q) =>
    q.get('cursor')
      ? { messages: [old(1), old(2, { subtype: 'channel_join' })] }
      : {
          messages: [old(9), old(5, { reply_count: 1, thread_ts: old(5).ts })],
          response_metadata: { next_cursor: 'p2' },
        },
  'conversations.replies': () => ({
    messages: [old(5), old(6, { user: 'UBOB', thread_ts: old(5).ts, text: 'An old reply' })],
  }),
};

export const examples: Examples = {
  secret: JSON.stringify({ botToken: 'xoxb-invented', signingSecret }),
  openSpace: 'COPEN',
  privateSpace: 'CPRIV',
  request(what, { now, text = 'The go-live for Nova is now 14 March.' }) {
    const body = JSON.stringify({
      type: 'event_callback',
      event: { channel: 'COPEN', channel_type: 'channel', ...events(text)[what] },
    });
    return { headers: sign(body, now), body };
  },
  app: async (input) => {
    const url = new URL(String(input));
    const answer = answers[url.pathname.replace('/api/', '')];
    return Response.json(
      answer ? { ok: true, ...answer(url.searchParams) } : { ok: false, error: 'unknown_method' },
    );
  },
};

import { expect, test } from 'vitest';
import { examples, sign } from '../../connectors/slack/src/examples.ts';
import slack from '../../connectors/slack/src/index.ts';

const now = new Date();
const secret = JSON.parse(examples.secret);
const send = (body: object) => {
  const text = JSON.stringify(body);
  return slack.receive({ headers: new Headers(sign(text, now)), body: text, now }, secret).changes;
};
const event = (e: object) =>
  send({
    type: 'event_callback',
    event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', ts: '1.1', ...e },
  });

test('direct and group messages are never read', () => {
  for (const channel_type of ['im', 'mpim', undefined])
    expect(event({ channel_type, text: 'A secret between two people' })).toEqual([
      { type: 'noise', reason: 'direct_message' },
    ]);
});
test('a link preview or a reply does not look like an edit', () => {
  expect(
    event({
      subtype: 'message_changed',
      message: { type: 'message', user: 'U1', text: 'Hello there', ts: '1.1' },
    }),
  ).toEqual([]);
});
test('a message edited until it is empty is removed', () => {
  const message = { type: 'message', user: 'U1', text: '', ts: '1.1', edited: { ts: '2.2' } };
  expect(event({ subtype: 'message_changed', message })).toContainEqual({
    type: 'removed',
    externalRef: 'C1:1.1',
  });
});
test('a private channel says so', () => {
  expect(event({ channel_type: 'group', text: 'Board only' })[0]).toMatchObject({
    item: { isPrivate: true },
  });
});
test('too many messages: the missed minute is read again', () => {
  expect(send({ type: 'app_rate_limited', minute_rate_limited: 1_798_700_000 })).toEqual([
    { type: 'missed', since: new Date(1_798_699_940_000) },
  ]);
});
test('the greeting only echoes something harmless', () => {
  const greet = (challenge: string) =>
    slack.greeting!({
      headers: new Headers(),
      body: JSON.stringify({ type: 'url_verification', challenge }),
      now,
    });
  expect(greet('abc123')).toBe('abc123');
  expect(greet('<script>')).toBeUndefined();
});

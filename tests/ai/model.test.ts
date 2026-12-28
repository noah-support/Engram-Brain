import { expect, test } from 'vitest';
import {
  asData,
  type Call,
  Choice,
  choosePrompt,
  claude,
  Reading,
  readPrompt,
  Verdicts,
} from '../../packages/orchestrator/src/index.ts';

/** The real client with a pretend provider behind it. */
function pretend(answer: object, status = 200) {
  const sent: any[] = [];
  const model = claude({
    apiKey: 'invented',
    small: 'claude-haiku-5-5',
    main: 'claude-sonnet-5-6',
    fetcher: async (_, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json(
        {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'x',
          stop_reason: 'end_turn',
          usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000 },
          ...answer,
        },
        { status, headers: { 'retry-after-ms': '1' } },
      );
    },
  });
  const calls: Call[] = [];
  const ask = (size: 'small' | 'main' = 'small') =>
    model.ask({ step: 'choose', size, system: choosePrompt, input: asData('x'), schema: Choice }, (c) =>
      calls.push(c),
    );
  return { sent, calls, ask, model };
}
const text = (value: string) => ({
  content: [
    { type: 'thinking', thinking: '', signature: 'x' },
    { type: 'text', text: value },
  ],
});

test('a good answer comes back with its cost', async () => {
  const p = pretend(text('{"choice":2}'));
  expect(await p.ask()).toEqual({ choice: 2 });
  expect(p.calls[0]).toMatchObject({
    outcome: 'ok',
    model: 'claude-haiku-5-5',
    inputTokens: 3000,
    cachedTokens: 2000,
  });
  expect(p.calls[0]!.cost).toBeCloseTo((1000 * 0.1 + 2000 * 0.01 + 100 * 0.5) / 1e6, 9);
});
test('sends no tools and no settings that the models refuse', async () => {
  const p = pretend(text('{"choice":"new"}'));
  await p.ask('main');
  expect(Object.keys(p.sent[0]).sort()).toEqual([
    'max_tokens',
    'messages',
    'model',
    'output_config',
    'system',
  ]);
  expect(p.sent[0]).toMatchObject({
    model: 'claude-sonnet-5-6',
    output_config: { effort: 'medium', format: { type: 'json_schema' } },
  });
});
test('a refusal, a cut-off answer and an answer in the wrong form count as "I do not know"', async () => {
  for (const answer of [
    { ...text('{"choice":2}'), stop_reason: 'refusal' },
    { ...text('{"choice":2}'), stop_reason: 'max_tokens' },
    { ...text('{"choice":2}'), stop_reason: 'schema_enforcement_failed' },
    text('{"choice":"maybe"}'),
    text('not json'),
    { content: [] },
  ]) {
    const p = pretend(answer);
    expect(await p.ask()).toBeNull();
    expect(p.calls[0]!.outcome).toBe('invalid');
  }
});
test('a provider that is down is reported with its status', async () => {
  const p = pretend({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, 529);
  await expect(p.ask()).rejects.toMatchObject({ status: 529 });
  expect(p.calls[0]!.outcome).toBe('failed');
});
test('every form is one the provider accepts', async () => {
  for (const schema of [Reading, Choice, Verdicts]) {
    const p = pretend(text('{}'));
    await p.model.ask(
      { step: 'x', size: 'small', system: readPrompt(''), input: '', schema: schema as any },
      () => {},
    );
    const form = JSON.stringify(p.sent[0].output_config.format.schema);
    expect(form).not.toMatch(/"(minimum|maximum|minLength|maxLength|pattern|nullable)"/);
    expect(form).toContain('"additionalProperties":false');
  }
});

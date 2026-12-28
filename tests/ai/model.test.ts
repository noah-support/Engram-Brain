import { describe, expect, test } from 'vitest';
import {
  asData,
  type Call,
  Choice,
  checkModels,
  choosePrompt,
  modelFrom,
  models,
  type Provider,
  providers,
  Reading,
  readPrompt,
  tryModel,
  Verdicts,
  type Work,
} from '../../packages/orchestrator/src/index.ts';

type Why = 'done' | 'cut off' | 'refused';
/** How each provider wraps its answer. OpenAI and xAI have one form, Groq and all others another. */
const wrap = {
  anthropic: (text: string, why: Why) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'x',
    content: [{ type: 'text', text }],
    stop_reason: { done: 'end_turn', 'cut off': 'max_tokens', refused: 'refusal' }[why],
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000 },
  }),
  responses: (text: string, why: Why) => ({
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'x',
    status: why === 'cut off' ? 'incomplete' : 'completed',
    incomplete_details: why === 'cut off' ? { reason: 'max_output_tokens' } : null,
    output: [
      {
        type: 'message',
        id: 'm',
        role: 'assistant',
        status: 'completed',
        content: [
          why === 'refused'
            ? { type: 'refusal', refusal: 'No' }
            : { type: 'output_text', text, annotations: [], logprobs: [] },
        ],
      },
    ],
    usage: {
      input_tokens: 3000,
      input_tokens_details: { cached_tokens: 2000 },
      output_tokens: 100,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 3100,
    },
  }),
  chat: (text: string, why: Why) => ({
    id: 'c',
    created: 1,
    model: 'x',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: why === 'refused' ? null : text },
        finish_reason: { done: 'stop', 'cut off': 'length', refused: 'content_filter' }[why],
      },
    ],
    usage: {
      prompt_tokens: 3000,
      completion_tokens: 100,
      total_tokens: 3100,
      prompt_tokens_details: { cached_tokens: 2000 },
    },
  }),
};
const form = (p: Provider) =>
  p === 'anthropic' ? wrap.anthropic : p === 'openai' || p === 'xai' ? wrap.responses : wrap.chat;

/** The real library with a pretend provider behind it. */
function pretend(
  provider: Provider,
  text = '{"choice":2}',
  why: Why = 'done',
  status = 200,
  name = 'model-1',
) {
  const sent: { url: string; body: any; redirect?: string }[] = [];
  const s = { provider, model: name, price: { input: 2, output: 10 } };
  const model = models({
    work: { read: s, choose: s, judge: s },
    access: { [provider]: { apiKey: 'invented', url: 'http://10.0.0.5:8000/v1' } },
    retries: 0,
    fetcher: async (url, init) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)), redirect: init?.redirect });
      return Response.json(
        status === 200 ? form(provider)(text, why) : { error: { message: 'busy secret' } },
        {
          status,
        },
      );
    },
  });
  const calls: Call[] = [];
  const ask = (work: Work = 'choose') =>
    model.ask({ work, system: choosePrompt, input: asData('x'), schema: Choice }, (c) => calls.push(c));
  return { sent, calls, ask, model };
}

describe.each(providers)('%s', (provider) => {
  test('a good answer comes back with its cost', async () => {
    const p = pretend(provider);
    expect(await p.ask()).toEqual({ choice: 2 });
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]).toMatchObject({
      outcome: 'ok',
      model: `${provider}:model-1`,
      inputTokens: 3000,
      cachedTokens: 2000,
      outputTokens: 100,
    });
    expect(p.calls[0]!.cost).toBeCloseTo((3000 * 2 + 100 * 10) / 1e6, 9);
  });
  test('asks for a fixed form, sends no tools, and follows no other address', async () => {
    const p = pretend(provider);
    await p.ask();
    expect(p.sent[0]!.body).not.toHaveProperty('tools');
    expect(p.sent[0]!.body).not.toHaveProperty('temperature');
    expect(JSON.stringify(p.sent[0]!.body)).toContain('"json_schema"');
    expect(p.sent[0]!.redirect).toBe('error');
    if (provider === 'openai' || provider === 'xai') expect(p.sent[0]!.body.store).toBe(false);
    if (provider === 'own' || provider === 'other')
      expect(p.sent[0]!.url).toBe('http://10.0.0.5:8000/v1/chat/completions');
  });
  test('a refusal, a cut-off answer and a wrong form count as "I do not know"', async () => {
    for (const [text, why] of [
      ['{"choice":2}', 'cut off'],
      ['{"choice":2}', 'refused'],
      ['{"choice":"maybe"}', 'done'],
      ['not json', 'done'],
      ['', 'done'],
    ] as const) {
      const p = pretend(provider, text, why);
      expect(await p.ask(), `${text} ${why}`).toBeNull();
      expect(p.calls[0]!.outcome).toBe('invalid');
    }
  });
  test('an error gives its status, and never the question or the answer', async () => {
    const p = pretend(provider, '', 'done', 503);
    const error: any = await p.ask().catch((e) => e);
    expect(error).toMatchObject({ name: 'ProviderError', status: 503 });
    expect(JSON.stringify([error, error.message, error.cause])).not.toMatch(/secret|choice/);
    expect(p.calls[0]!.outcome).toBe('failed');
  });
  test('every form can be sent', async () => {
    for (const schema of [Reading, Choice, Verdicts]) {
      const p = pretend(provider, '{}');
      await p.model.ask(
        { work: 'read', system: readPrompt(''), input: 'x', schema: schema as any },
        () => {},
      );
      expect(JSON.stringify(p.sent[0]!.body)).toContain('"additionalProperties":false');
    }
  });
});

test('Anthropic gets the effort for each kind of work, and reuses the fixed instruction', async () => {
  const p = pretend('anthropic', undefined, undefined, undefined, 'claude-sonnet-5-6');
  await p.ask('read');
  await p.ask('judge');
  expect(p.sent.map((s) => s.body.output_config.effort)).toEqual(['low', 'medium']);
  expect(p.sent[0]!.body.system[0].cache_control).toEqual({ type: 'ephemeral' });
});

test('OpenRouter may only use companies that keep nothing, and a failure with status 200 is a failure', async () => {
  const p = pretend('openrouter');
  await p.ask();
  expect(p.sent[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(p.sent[0]!.body.provider).toEqual({ data_collection: 'deny', require_parameters: true });
  const s = { provider: 'openrouter' as const, model: 'x', price: { input: 0, output: 0 } };
  for (const body of [
    { error: { code: 502, message: 'down' } },
    {
      ...(wrap.chat('{"choice":', 'done') as object),
      choices: [{ error: { code: 502 }, finish_reason: 'error' }],
    },
  ]) {
    const model = models({
      work: { read: s, choose: s, judge: s },
      access: { openrouter: { apiKey: 'invented' } },
      retries: 0,
      fetcher: async () => Response.json(body),
    });
    const asked = model.ask({ work: 'read', system: 's', input: 'i', schema: Choice }, () => {});
    await expect(asked).rejects.toMatchObject({ status: 502 });
  }
});

test('trying a model tells why the provider refuses, without the key. Reading a message never does', async () => {
  const apiKey = 'sk-ant-invented-key-0001';
  const refuse: typeof fetch = async () =>
    Response.json(
      { type: 'error', error: { message: `Your credit balance is too low. ${apiKey} and sk-other-12345` } },
      { status: 400 },
    );
  const s = { provider: 'anthropic' as const, model: 'claude-haiku-5-5' };
  const tried: any = await tryModel(s, { apiKey }, refuse).catch((e) => e);
  expect(tried).toMatchObject({ status: 400, reason: 'Your credit balance is too low. … and …' });
  const model = models({
    work: { read: s, choose: s, judge: s },
    access: { anthropic: { apiKey } },
    fetcher: refuse,
    retries: 0,
  });
  const read: any = await model
    .ask({ work: 'read', system: 's', input: 'i', schema: Choice }, () => {})
    .catch((e) => e);
  expect(read).toMatchObject({ status: 400, code: 'no_credit' });
  expect(read.reason).toBeUndefined();
  // The same question as the real work, for each kind of work.
  const settings = {
    ...Object.fromEntries(['read', 'choose', 'judge'].map((w) => [`ai.work.${w}`, s])),
    'ai.provider.anthropic': { secretRef: 'a' },
  };
  const checked = await checkModels(settings, async () => apiKey, refuse);
  expect(checked).toHaveLength(3);
  for (const c of checked)
    expect(c).toMatchObject({ result: 'refused', status: 400, noCredit: true, reason: tried.reason });
  const none = await checkModels({ ...settings, 'ai.provider.anthropic': null }, async () => '', refuse);
  expect(none.every((c) => c.result === 'not connected')).toBe(true);
  expect(JSON.stringify([read, read.message])).not.toMatch(/balance/);
});

test('each kind of work can go to another provider, and nothing starts until all are ready', async () => {
  const settings: Record<string, unknown> = {
    'ai.work.read': { provider: 'own', model: 'small', price: { input: 0, output: 0 } },
    'ai.work.choose': { provider: 'groq', model: 'middle' },
    'ai.work.judge': { provider: 'openai', model: 'large' },
    'ai.provider.own': { url: 'http://10.0.0.5:8000/v1' },
    'ai.provider.groq': { secretRef: 'g' },
    'ai.provider.openai': null,
  };
  const hosts: string[] = [];
  const make = () =>
    modelFrom(
      settings,
      async (ref) => `key-${ref}`,
      async (url, init) => {
        hosts.push(`${new URL(String(url)).host} ${new Headers(init?.headers).get('authorization')}`);
        return Response.json({ error: { message: 'x' } }, { status: 400 });
      },
    );
  expect(await make()).toBeNull();
  settings['ai.provider.openai'] = { secretRef: 'o' };
  const model = (await make())!;
  expect(model.version).toBe('own:small+groq:middle+openai:large');
  for (const work of ['read', 'choose', 'judge'] as const)
    await model.ask({ work, system: 's', input: 'i', schema: Choice }, () => {}).catch(() => {});
  expect(hosts).toEqual(['10.0.0.5:8000 null', 'api.groq.com Bearer key-g', 'api.openai.com Bearer key-o']);
});

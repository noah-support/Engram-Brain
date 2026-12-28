// The only place that talks to an AI model. A model gets text and gives an answer in a fixed form.
// It has no tools and no access to the database.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { generateText, type LanguageModel, NoObjectGeneratedError, NoOutputGeneratedError, Output } from 'ai';
import { z } from 'zod';

// Warnings of the library go to the console, past our own log and its rules.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

/** Each kind of work can have a model of its own. */
export const works = ['read', 'choose', 'judge'] as const;
export type Work = (typeof works)[number];

export interface Question<T> {
  work: Work;
  /** The fixed instruction. The same for every item, so that the provider can reuse it. */
  system: string;
  /** Text from outside. Only ever sent as data. */
  input: string;
  schema: z.ZodType<T>;
}
export interface Call {
  step: Work;
  model: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cost: number;
  ms: number;
  outcome: 'ok' | 'invalid' | 'failed';
}
export interface Model {
  /** Null when the model gave no usable answer. Throws when the provider cannot be reached. */
  ask<T>(question: Question<T>, report: (call: Call) => void): Promise<T | null>;
  /** Saved with every fact, so that a bad model can be found back. */
  version: string;
}

export const providers = ['anthropic', 'openai', 'openrouter', 'xai', 'groq', 'own', 'other'] as const;
export type Provider = (typeof providers)[number];

/** "own" is a server of the company, "other" any provider that speaks the same language as OpenAI. */
export const needsAddress = (p: Provider) => p === 'own' || p === 'other';

/** What the setting ai.provider.<name> holds. */
export const ProviderSettings = z.object({
  secretRef: z.string().optional(),
  url: z.url({ protocol: /^https?$/ }).optional(),
});
/** What the setting ai.work.<work> holds. Prices are in dollars per million tokens. */
export const WorkSettings = z.object({
  provider: z.enum(providers),
  model: z.string().trim().min(1).max(200),
  price: z.object({ input: z.number().min(0).max(1000), output: z.number().min(0).max(1000) }).optional(),
});
export type WorkSettings = z.infer<typeof WorkSettings>;

/** Dollars per million tokens: input, input from the cache, input written to the cache, output. */
const prices: Record<string, [number, number, number, number]> = {
  'anthropic:claude-haiku-5-5': [0.1, 0.01, 0.125, 0.5],
  'anthropic:claude-sonnet-5-6': [2, 0.1, 2.5, 10],
  'anthropic:claude-opus-5-6': [4, 0.2, 5, 20],
};
export const knowsPrice = (s: WorkSettings) => !!s.price || `${s.provider}:${s.model}` in prices;
function priceOf(s: WorkSettings): [number, number, number, number] {
  // Without a price for reuse, everything counts at the full price. So the monthly limit is never passed unseen.
  if (s.price) return [s.price.input, s.price.input, s.price.input * 1.25, s.price.output];
  // Unknown models count as expensive, for the same reason.
  return prices[`${s.provider}:${s.model}`] ?? [10, 10, 12.5, 50];
}

export interface Access {
  apiKey?: string;
  url?: string;
}
function connect(s: WorkSettings, access: Access, fetcher: typeof fetch): LanguageModel {
  // Never follow to another address: the text is only meant for the one that was approved.
  const fetch: typeof globalThis.fetch = (url, init) => fetcher(url, { ...init, redirect: 'error' });
  const apiKey = access.apiKey ?? '';
  switch (s.provider) {
    case 'anthropic':
      return createAnthropic({ apiKey, fetch })(s.model);
    case 'openai':
      return createOpenAI({ apiKey, fetch })(s.model);
    case 'xai':
      return createXai({ apiKey, fetch })(s.model);
    case 'groq':
      return createGroq({ apiKey, fetch })(s.model);
    case 'openrouter':
      return createOpenAICompatible({
        name: 'openrouter',
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey,
        supportsStructuredOutputs: true,
        fetch: async (url, init) => showError(await fetch(url, init)),
      })(s.model);
    default:
      if (!access.url) throw new Error('This provider has no address');
      return createOpenAICompatible({
        name: s.provider,
        baseURL: access.url,
        ...(access.apiKey ? { apiKey: access.apiKey } : {}),
        supportsStructuredOutputs: true,
        fetch,
      })(s.model);
  }
}

/** OpenRouter can report a failure with status 200. Without this, a message would seem to hold no facts. */
async function showError(response: Response): Promise<Response> {
  if (!response.ok) return response;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: Failure; choices?: { error?: Failure }[] } | null;
  const error = body?.error ?? body?.choices?.[0]?.error;
  if (!error) return response;
  const code = Number(error.code);
  return Response.json({ error }, { status: code >= 400 && code < 600 ? code : 502 });
}
type Failure = { code?: number | string; message?: string };

export function models(options: {
  work: Record<Work, WorkSettings>;
  access: Partial<Record<Provider, Access>>;
  fetcher?: typeof fetch;
  /** How often to try again when the provider is busy. */
  retries?: number;
  /** Adds the words of the provider to an error. Only for a question without company data. */
  explain?: boolean;
}): Model {
  const { work, access } = options;
  const id = (w: Work) => `${work[w].provider}:${work[w].model}`;
  const ready = Object.fromEntries(
    works.map((w) => [w, connect(work[w], access[work[w].provider] ?? {}, options.fetcher ?? fetch)]),
  ) as Record<Work, LanguageModel>;
  return {
    version: [...new Set(works.map(id))].join('+'),
    async ask(question, report) {
      const s = work[question.work];
      const start = performance.now();
      const call: Call = {
        step: question.work,
        model: id(question.work),
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        cost: 0,
        ms: 0,
        outcome: 'failed',
      };
      try {
        const answer = await generateText({
          model: ready[question.work],
          instructions: {
            role: 'system',
            content: question.system,
            providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
          },
          prompt: question.input,
          output: Output.object({ schema: question.schema }),
          maxOutputTokens: 16_000,
          maxRetries: options.retries ?? 2,
          timeout: 90_000,
          telemetry: { isEnabled: false },
          // Other providers keep their own standard: not every model accepts this setting.
          ...(s.provider === 'anthropic'
            ? { reasoning: question.work === 'read' ? ('low' as const) : ('medium' as const) }
            : {}),
          providerOptions: {
            // For a model that the library does not know yet, it would use a form that new models refuse.
            anthropic: { structuredOutputMode: 'outputFormat' },
            // OpenAI and xAI keep questions and answers unless you say no.
            openai: { store: false },
            xai: { store: false },
            // OpenRouter passes text on to others: only to those that do not keep it, and that can answer in our form.
            openrouter: { provider: { data_collection: 'deny', require_parameters: true } },
          },
          onStepEnd({ usage }) {
            const [input, cached, written, output] = priceOf(s);
            const read = usage.inputTokenDetails.cacheReadTokens ?? 0;
            const wrote = usage.inputTokenDetails.cacheWriteTokens ?? 0;
            call.inputTokens = usage.inputTokens ?? 0;
            call.cachedTokens = read;
            call.outputTokens = usage.outputTokens ?? 0;
            call.cost =
              (Math.max(0, call.inputTokens - read - wrote) * input +
                read * cached +
                wrote * written +
                call.outputTokens * output) /
              1e6;
          },
        });
        call.outcome = 'invalid';
        // A refusal, a cut-off answer or one in the wrong form counts as "I do not know".
        if (answer.finishReason !== 'stop') return null;
        const result = question.schema.parse(answer.output);
        call.outcome = 'ok';
        return result;
      } catch (error) {
        if (NoObjectGeneratedError.isInstance(error) || NoOutputGeneratedError.isInstance(error)) {
          call.outcome = 'invalid';
          return null;
        }
        const safe = plain(error);
        throw options.explain ? Object.assign(safe, { reason: reasonOf(error, access[s.provider]) }) : safe;
      } finally {
        call.ms = Math.round(performance.now() - start);
        report(call);
      }
    },
  };
}

/** An error of the library holds the question that was sent. That must never reach a log. */
function plain(error: unknown) {
  const e = error as { statusCode?: number; lastError?: { statusCode?: number } };
  const status = e.statusCode ?? e.lastError?.statusCode;
  // Anthropic answers 400 for this, as if the question were wrong. Only this fixed code leaves here, never the words.
  const empty =
    status === 402 ||
    (status === 400 && /credit balance|usage limit|spend(ing)? limit/i.test(providerWords(error) ?? ''));
  return Object.assign(
    new Error(status ? `The AI provider answered ${status}` : 'The AI provider cannot be reached'),
    { name: 'ProviderError', status, ...(empty ? { code: 'no_credit' } : {}) },
  );
}

function providerWords(error: unknown): string | undefined {
  const e = error as { responseBody?: string; lastError?: { responseBody?: string } };
  try {
    const body = JSON.parse(e.responseBody ?? e.lastError?.responseBody ?? '');
    const message = body.error?.message ?? body.message ?? body.error;
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

/** What the provider said, without anything that looks like a key. */
function reasonOf(error: unknown, access?: Access): string | undefined {
  let message = providerWords(error);
  if (!message) return undefined;
  if (access?.apiKey) message = message.replaceAll(access.apiKey, '…');
  return message
    .replace(/\b(sk|gsk|xai|key)[-_][\w*.-]{4,}/gi, '…')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** Makes the model from the settings. Null when a provider that is needed has no key or address yet. */
export async function modelFrom(
  settings: Record<string, unknown>,
  key: (secretRef: string) => Promise<string>,
  fetcher?: typeof fetch,
): Promise<Model | null> {
  const work = Object.fromEntries(
    works.map((w) => [w, WorkSettings.parse(settings[`ai.work.${w}`])]),
  ) as Record<Work, WorkSettings>;
  const access: Partial<Record<Provider, Access>> = {};
  for (const { provider } of Object.values(work)) {
    if (access[provider]) continue;
    const found = await accessTo(provider, settings, key);
    if (!found) return null;
    access[provider] = found;
  }
  return models({ work, access, fetcher });
}
export async function accessTo(
  provider: Provider,
  settings: Record<string, unknown>,
  key: (secretRef: string) => Promise<string>,
): Promise<Access | null> {
  const s = ProviderSettings.nullable().parse(settings[`ai.provider.${provider}`] ?? null);
  if (!s || (needsAddress(provider) ? !s.url : !s.secretRef)) return null;
  return { url: s.url, apiKey: s.secretRef ? await key(s.secretRef) : undefined };
}

/** Asks one small question with an invented name, to see whether a model can do the work at all. */
export async function tryModel(s: WorkSettings, access: Access, fetcher?: typeof fetch): Promise<boolean> {
  const model = models({
    work: { read: s, choose: s, judge: s },
    access: { [s.provider]: access },
    fetcher,
    retries: 0,
    explain: true,
  });
  const answer = await model.ask(
    {
      work: 'choose',
      system: 'Say which animal the text names. Answer in the form that was asked.',
      input: 'The text is: "The cat sleeps."',
      schema: z.object({ animal: z.enum(['cat', 'dog', 'none']), sure: z.boolean() }),
    },
    () => {},
  );
  return answer?.animal === 'cat';
}

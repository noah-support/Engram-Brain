// The only place that talks to an AI model. A model gets text and gives an answer in a fixed form.
// It has no tools and no access to the database.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';

export interface Question<T> {
  step: string;
  size: 'small' | 'main';
  /** The fixed instruction. The same for every item, so that the provider can reuse it. */
  system: string;
  /** Text from outside. Only ever sent as data. */
  input: string;
  schema: z.ZodType<T>;
}
export interface Call {
  step: string;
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

/** Dollars per million tokens: input, input from the cache, input written to the cache, output. */
const prices: Record<string, [number, number, number, number]> = {
  'claude-haiku-5-5': [0.1, 0.01, 0.125, 0.5],
  'claude-sonnet-5-6': [2, 0.1, 2.5, 10],
  'claude-opus-5-6': [4, 0.2, 5, 20],
};
/** Unknown models count as expensive, so that the monthly limit stays safe. */
const unknown: [number, number, number, number] = [10, 1, 12.5, 50];

export function claude(options: {
  apiKey: string;
  small: string;
  main: string;
  fetcher?: typeof fetch;
}): Model {
  const client = new Anthropic({
    apiKey: options.apiKey,
    timeout: 90_000,
    maxRetries: 2,
    fetch: options.fetcher,
  });
  return {
    version: `${options.small}+${options.main}`,
    async ask(question, report) {
      const model = options[question.size];
      const start = performance.now();
      const call: Call = {
        step: question.step,
        model,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        cost: 0,
        ms: 0,
        outcome: 'failed',
      };
      try {
        const response = await client.messages.create({
          model,
          max_tokens: 16_000,
          system: [{ type: 'text', text: question.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: question.input }],
          output_config: {
            effort: question.size === 'small' ? 'low' : 'medium',
            format: zodOutputFormat(question.schema),
          },
        });
        const u = response.usage;
        const [input, cached, written, output] = prices[model] ?? unknown;
        const read = u.cache_read_input_tokens ?? 0;
        const wrote = u.cache_creation_input_tokens ?? 0;
        call.inputTokens = u.input_tokens + read + wrote;
        call.cachedTokens = read;
        call.outputTokens = u.output_tokens;
        call.cost =
          (u.input_tokens * input + read * cached + wrote * written + u.output_tokens * output) / 1e6;
        call.outcome = 'invalid';
        // A refusal, a cut-off answer or one in the wrong form counts as "I do not know".
        if (response.stop_reason !== 'end_turn') return null;
        const text = response.content.findLast((b) => b.type === 'text')?.text ?? '';
        let answer: unknown;
        try {
          answer = JSON.parse(text);
        } catch {
          return null;
        }
        const checked = question.schema.safeParse(answer);
        if (!checked.success) return null;
        call.outcome = 'ok';
        return checked.data;
      } finally {
        call.ms = Math.round(performance.now() - start);
        report(call);
      }
    },
  };
}

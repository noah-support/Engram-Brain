// Asks each kind of work one invented question in its real form, to see whether the chosen models can do it.
import type { z } from 'zod';
import { accessTo, models, type Provider, type Work, WorkSettings, works } from './model.ts';
import { asData, Choice, choosePrompt, judgePrompt, Reading, readPrompt, Verdicts } from './prompts.ts';

const message = 'The go-live of project Nova is 14 March 2027.';
const questions: Record<Work, { system: string; input: string; schema: z.ZodType }> = {
  read: {
    system: readPrompt(
      'Project: A piece of work with an end\n  - Go-live date (date): The day the project goes live',
    ),
    input: asData({ message, author: 'Ann', date: '2027-01-04', people: {}, conversation: [] }),
    schema: Reading,
  },
  choose: {
    system: choosePrompt,
    input: asData({
      name: 'Nova',
      type: 'Project',
      message,
      candidates: [{ number: 1, name: 'Project Nova' }],
    }),
    schema: Choice,
  },
  judge: {
    system: judgePrompt,
    input: asData({ message, new_fact: message, known_facts: [{ number: 1, fact: message }] }),
    schema: Verdicts,
  },
};

export interface Checked {
  work: Work;
  provider: Provider;
  model: string;
  result: 'works' | 'not connected' | 'refused' | 'not reached' | 'wrong form';
  status?: number;
  /** What the provider said. Safe to show, because the question held no company data. */
  reason?: string;
  noCredit?: boolean;
}

export async function checkModels(
  settings: Record<string, unknown>,
  key: (secretRef: string) => Promise<string>,
  fetcher?: typeof fetch,
): Promise<Checked[]> {
  return Promise.all(
    works.map(async (work): Promise<Checked> => {
      const s = WorkSettings.parse(settings[`ai.work.${work}`]);
      const base = { work, provider: s.provider, model: s.model };
      const access = await accessTo(s.provider, settings, key);
      if (!access) return { ...base, result: 'not connected' };
      const model = models({
        work: { read: s, choose: s, judge: s },
        access: { [s.provider]: access },
        fetcher,
        retries: 0,
        explain: true,
      });
      try {
        const answer = await model.ask({ work, ...questions[work] }, () => {});
        return { ...base, result: answer ? 'works' : 'wrong form' };
      } catch (error) {
        const { status, reason, code } = error as { status?: number; reason?: string; code?: string };
        return {
          ...base,
          result: status ? 'refused' : 'not reached',
          status,
          reason,
          noCredit: code === 'no_credit',
        };
      }
    }),
  );
}

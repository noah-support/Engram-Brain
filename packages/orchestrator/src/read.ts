// Takes one item through the steps from text to memory. The AI handles language, code handles every decision.
import type { Database, Row } from '@engram/brainstem';
import type { Call, Model, Question } from './model.ts';
import {
  asData,
  Choice,
  choosePrompt,
  judgePrompt,
  promptVersion,
  Reading,
  readPrompt,
  Verdicts,
} from './prompts.ts';

interface Item {
  id: string;
  text: string;
  author: string | null;
  occurred_at: string;
  origin: string;
  trace_id: string;
  region_id: string;
  thread: { author: string | null; text: string }[];
  people: Record<string, string>;
}
interface Attribute {
  id: string;
  name: string;
  definition: string;
  value_type: string;
  target: string | null;
  single: boolean;
}
interface Type {
  type_id: string;
  type: string;
  definition: string;
  attributes: Attribute[];
}
type Fact = Reading['facts'][number];
/** Why something waits for more context. */
class Unsure extends Error {}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class Reader {
  readonly #db: Database;
  readonly #model: Model;
  constructor(options: { db: Database; model: Model }) {
    this.#db = options.db;
    this.#model = options.model;
  }

  #rows = (sql: string, args: unknown[]): Promise<Row[]> => this.#db.as({}, (tx) => tx.rows(sql, args));
  #value = (sql: string, args: unknown[]) => this.#db.as({}, (tx) => tx.value(sql, args));

  async #ask<T>(item: Item, question: Question<T>): Promise<T | null> {
    const calls: Call[] = [];
    try {
      return await this.#model.ask(question, (c) => calls.push(c));
    } finally {
      for (const c of calls)
        await this.#rows(
          `insert into brainstem.ai_call (step, model, prompt_version, stimulus_id, region_id, trace_id, input_tokens,
             cached_tokens, output_tokens, cost_usd, duration_ms, outcome) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            c.step,
            c.model,
            promptVersion,
            item.id,
            item.region_id,
            item.trace_id,
            c.inputTokens,
            c.cachedTokens,
            c.outputTokens,
            c.cost,
            c.ms,
            c.outcome,
          ],
        );
    }
  }

  /** Reads one item and saves what it holds. "gone" when it was edited or deleted in the meantime. */
  async read(stimulus: string): Promise<'saved' | 'gone'> {
    const item: Item | null = await this.#value('select senses.item_to_read($1)', [stimulus]);
    if (!item) return 'gone';
    const types: Type[] = await this.#value('select hippocampus.vocabulary($1)', [stimulus]);
    const vocabulary = types
      .map(
        (t) =>
          `${t.type}: ${t.definition}\n${t.attributes
            .map(
              (a) =>
                `  - ${a.name} (${a.target ? `relation with ${a.target}` : a.value_type}): ${a.definition}`,
            )
            .join('\n')}`,
      )
      .join('\n');
    const reading = await this.#ask(item, {
      step: 'read',
      size: 'small',
      system: readPrompt(vocabulary),
      input: asData({
        message: item.text,
        author: item.author,
        date: item.occurred_at.slice(0, 10),
        people: item.people,
        conversation: item.thread,
      }),
      schema: Reading,
    });
    if (!reading) throw new Error('The model gave no usable answer');
    for (let attempt = 1; ; attempt++) {
      const saved = [];
      for (const fact of reading.facts) {
        // Step 3: no quote, no fact. A9: no judgements about people.
        if (!fact.quote.trim() || !item.text.includes(fact.quote) || fact.judges_a_person) continue;
        const ready = await this.#name(item, types, fact);
        if (ready) saved.push(ready);
      }
      try {
        return await this.#value('select hippocampus.save_reading($1, $2, $3, $4)', [
          stimulus,
          JSON.stringify(saved),
          this.#model.version,
          promptVersion,
        ]);
      } catch (error) {
        // Another item answered the same question while we were judging.
        if ((error as { code?: string }).code !== 'EG409' || attempt >= 3) throw error;
      }
    }
  }

  /** Steps 4 to 6 for one fact. Null when it does not fit at all. */
  async #name(item: Item, types: Type[], fact: Fact) {
    const base = { quote: fact.quote, content: fact.content };
    const type = types.find((t) => same(t.type, fact.type));
    if (!type) return null;
    if (!fact.sure) return { ...base, waiting_for: 'context' };
    try {
      let attribute = type.attributes.find((a) => same(a.name, fact.attribute));
      let attributeId = attribute?.id;
      if (!attribute) {
        if (!fact.new_attribute) return null;
        attributeId = await this.#value('select hippocampus.propose_attribute($1, $2, $3)', [
          item.id,
          type.type_id,
          JSON.stringify({ name: fact.attribute, ...fact.new_attribute }),
        ]);
        if (!attributeId) return null;
        attribute = { id: attributeId, name: fact.attribute, target: null, ...fact.new_attribute };
      }
      const entity = await this.#entity(item, type, fact.name);
      const target = attribute.target ? types.find((t) => t.type === attribute.target) : undefined;
      const targetId = target ? await this.#entity(item, target, fact.value) : null;
      const judged = await this.#judge(item, fact, entity, attribute, targetId);
      return {
        ...base,
        seen: judged.seen,
        reading: {
          entity_id: entity,
          attribute_id: attributeId,
          value: targetId ? null : fact.value.trim(),
          value_entity_id: targetId,
          ...judged.matches,
        },
      };
    } catch (error) {
      if (error instanceof Unsure) return { ...base, waiting_for: error.message };
      throw error;
    }
  }

  /** Outside ID first, then the exact name. Only then the model, and it may only choose or say it does not know. */
  async #entity(item: Item, type: Type, called: string): Promise<string> {
    const name = called
      .trim()
      .replace(/^<@([A-Z0-9]+)>$/, '$1')
      .replace(/^@/, '');
    if (!name) throw new Unsure('who');
    const found = await this.#rows('select * from hippocampus.find_entities($1, $2, $3)', [
      item.id,
      type.type_id,
      name,
    ]);
    const exact = found.filter((f) => f.exact);
    if (exact.length === 1) return exact[0]!.id;
    // Two people can both be called Jan. A name alone never chooses between them.
    if (exact.length > 1) throw new Unsure('who');
    // An ID nobody knows yet: the hourly comparison with the app will bring the name.
    if (item.text.includes(`<@${name}>`)) throw new Unsure('who');
    if (found.length) {
      const answer = await this.#ask(item, {
        step: 'choose',
        size: 'main',
        system: choosePrompt,
        input: asData({
          name,
          type: type.type,
          message: item.text,
          candidates: found.map((f, i) => ({ number: i + 1, name: f.name })),
        }),
        schema: Choice,
      });
      if (typeof answer?.choice === 'number') {
        const chosen = found[answer.choice - 1];
        if (!chosen) throw new Unsure('who');
        return chosen.id;
      }
      if (answer?.choice !== 'new') throw new Unsure('who');
    }
    return this.#value('select hippocampus.entity_for($1, $2)', [type.type_id, name]);
  }

  async #judge(item: Item, fact: Fact, entity: string, attribute: Attribute, target: string | null) {
    const rivals = await this.#rows('select * from hippocampus.rivals($1, $2, $3)', [
      item.id,
      entity,
      attribute.id,
    ]);
    const seen = rivals.map((r) => r.id);
    const equal = rivals.find((r) =>
      target ? r.value_entity_id === target : r.value && same(r.value, fact.value),
    );
    if (!rivals.length || (equal && (rivals.length === 1 || !attribute.single)))
      return { seen, matches: equal ? { same: equal.id } : {} };
    // Two relations or dates that differ are never the same answer, but text needs reading.
    const answer = await this.#ask(item, {
      step: 'judge',
      size: 'main',
      system: judgePrompt,
      input: asData({
        question: `${attribute.name}: ${attribute.definition}`,
        one_answer_at_a_time: attribute.single,
        new_fact: fact.content,
        message: item.text,
        date: item.occurred_at.slice(0, 10),
        known: rivals.map((r, i) => ({
          number: i + 1,
          fact: r.content,
          since: r.since?.toISOString().slice(0, 10),
        })),
      }),
      schema: Verdicts,
    });
    if (!answer) throw new Unsure('judgement');
    const those = (relation: string) =>
      answer.verdicts.filter((v) => v.relation === relation).flatMap((v) => rivals[v.number - 1]?.id ?? []);
    if (attribute.single && those('unsure').length) throw new Unsure('judgement');
    return {
      seen,
      matches: {
        same: equal?.id ?? (attribute.value_type === 'text' ? those('same')[0] : undefined),
        supersedes: those('supersedes'),
        contradicts: those('contradicts'),
      },
    };
  }
}

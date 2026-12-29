// Takes items from the queue and reads them, a few at a time.
import type { Database } from '@mineness/brainstem';
import type { Reader } from './read.ts';

export class Worker {
  readonly #db: Database;
  readonly #reader: Reader;
  readonly #atOnce: number;
  readonly #failed: (stimulus: string, error: Error) => void;
  readonly #running = new Set<Promise<void>>();
  /** After repeated failures the model provider gets a rest. */
  #failures = 0;
  #restUntil = 0;

  constructor(options: {
    db: Database;
    reader: Reader;
    atOnce?: number;
    failed?: (stimulus: string, error: Error) => void;
  }) {
    this.#db = options.db;
    this.#reader = options.reader;
    this.#atOnce = options.atOnce ?? 16;
    this.#failed = options.failed ?? (() => {});
  }

  /** Starts what there is room for. Gives the number of items it started. */
  async step(): Promise<number> {
    const room = this.#atOnce - this.#running.size;
    if (room <= 0 || Date.now() < this.#restUntil) return 0;
    // One careful try after a rest.
    const jobs = await this.#db.as({}, (tx) =>
      tx.rows('select * from senses.claim($1)', [this.#failures >= 5 ? 1 : room]),
    );
    for (const job of jobs) {
      const work = this.#one(job.job_id, job.stimulus_id).finally(() => this.#running.delete(work));
      this.#running.add(work);
    }
    return jobs.length;
  }

  async #one(job: string, stimulus: string) {
    try {
      await this.#reader.read(stimulus);
      this.#failures = 0;
    } catch (error) {
      this.#failed(stimulus, error as Error);
      // The provider cannot be reached or is busy: that is not the fault of this item.
      const { status, code } = error as { status?: number; code?: string };
      const provider =
        /^API(Connection|User)/.test((error as Error).constructor.name) ||
        status === 401 ||
        status === 403 ||
        status === 429 ||
        code === 'no_credit' ||
        (status ?? 0) >= 500;
      if (provider && ++this.#failures >= 5) this.#restUntil = Date.now() + 60_000;
      await this.#db
        .as({}, (tx) =>
          tx.rows('select senses.job_failed($1, $2, $3)', [job, (error as Error).name, provider]),
        )
        .catch((e) => this.#failed(stimulus, e));
    }
  }

  /** Waits until everything that runs has finished. */
  async idle() {
    while (this.#running.size) await Promise.all(this.#running);
  }
}

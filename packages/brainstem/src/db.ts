import pg from 'pg';

// Counts fit in a normal number.
pg.types.setTypeParser(20, Number);

export type Row = Record<string, any>;
export interface Tx {
  rows(sql: string, args?: unknown[]): Promise<Row[]>;
  one(sql: string, args?: unknown[]): Promise<Row | undefined>;
  /** The first field of the first row. */
  value<T = any>(sql: string, args?: unknown[]): Promise<T>;
}
export interface Who {
  principalId?: string | null;
  sessionId?: string | null;
}

export class Database {
  readonly pool: pg.Pool;
  constructor(url: string, options: { max?: number; timeoutMs?: number } = {}) {
    this.pool = new pg.Pool({
      connectionString: url,
      max: options.max ?? 20,
      connectionTimeoutMillis: 5000,
      statement_timeout: options.timeoutMs ?? 15_000,
    });
    // A connection that breaks while idle must not stop the server.
    this.pool.on('error', () => {});
  }

  /** Runs everything in one transaction, as this person. Row security depends on it. */
  async as<T>(who: Who, work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin');
      await client.query(`select set_config('app.principal_id', $1, true), set_config('app.session_id', $2, true)`, [
        who.principalId ?? '',
        who.sessionId ?? '',
      ]);
      const tx: Tx = {
        rows: async (sql, args) => (await client.query(sql, args)).rows,
        one: async (sql, args) => (await client.query(sql, args)).rows[0],
        value: async (sql, args) => {
          const row = (await client.query(sql, args)).rows[0];
          return row ? (Object.values(row)[0] as any) : undefined;
        },
      };
      const result = await work(tx);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch((e) => {
        broken = e;
      });
      throw error;
    } finally {
      client.release(broken);
    }
  }

  close = () => this.pool.end();
}

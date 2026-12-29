// Receives what the apps send. Everything goes through the same steps, whatever app it comes from.
import type { Database, KeyStore, Tx } from '@mineness/brainstem';
import { type Change, type Connector, Refused, type Request } from '@mineness/connector-kit';
import { hideSecrets } from './secrets.ts';

export type Connectors = Record<string, Connector>;
export const registry = (list: Connector[]): Connectors => Object.fromEntries(list.map((c) => [c.system, c]));
export type Lane = 'fast' | 'batch' | 'history';

const longest = 100_000;

/** Saves the changes of one request. The database decides who may see them. */
export async function take(
  tx: Tx,
  connector: Pick<Connector, 'recordTypes'>,
  connection: string,
  changes: Change[],
  lane?: Lane,
) {
  const noise = new Map<string, number>();
  let saved = 0;
  for (const change of changes) {
    if (change.type === 'noise') noise.set(change.reason, (noise.get(change.reason) ?? 0) + 1);
    else if (change.type === 'removed')
      await tx.rows('select senses.receive_removal($1, $2)', [connection, change.externalRef]);
    else if (change.type === 'missed')
      await tx.rows('select senses.catch_up($1, $2)', [connection, change.since]);
    else if (change.type === 'access') await tx.rows('select senses.want_sync($1)', [connection]);
    else {
      const { item } = change;
      const kind = connector.recordTypes[item.recordType];
      if (!kind) throw new Error(`Unknown record type ${item.recordType}`);
      // PostgreSQL cannot store the character with number zero.
      const { text, found } = hideSecrets(item.text.slice(0, longest).replaceAll('\0', ''));
      const result = await tx.value('select senses.receive($1)', [
        JSON.stringify({
          connection_id: connection,
          record_type: item.recordType,
          external_ref: item.externalRef,
          version: item.version,
          space: item.space,
          is_private: item.isPrivate ?? false,
          context_ref: item.contextRef,
          url: item.path,
          author: item.author,
          changed_by: item.changedBy,
          occurred_at: item.occurredAt,
          text,
          secrets: found,
          rank: item.changedBy === 'person' || kind.rank === 'system' ? kind.rank : 'unverified',
          lane: lane ?? kind.lane,
        }),
      ]);
      if (result === 'saved') saved++;
    }
  }
  for (const [reason, n] of noise)
    await tx.rows('select senses.count_dropped($1, $2, $3)', [connection, reason, n]);
  return saved;
}

export class Thalamus {
  readonly #db: Database;
  readonly #keys: KeyStore;
  readonly #connectors: Connectors;
  /** A key never changes under the same reference, so it can stay in memory. */
  readonly #secrets = new Map<string, unknown>();

  constructor(options: { db: Database; keys: KeyStore; connectors: Connectors }) {
    this.#db = options.db;
    this.#keys = options.keys;
    this.#connectors = options.connectors;
  }

  connector = (system: string): Connector | undefined => this.#connectors[system];

  async #secret(connector: Connector, ref: string) {
    if (!this.#secrets.has(ref))
      this.#secrets.set(ref, connector.secret.parse(JSON.parse(await this.#keys.get(ref))));
    return this.#secrets.get(ref);
  }

  /** One address per app. The signature tells which connection it is. Throws Refused when none fits. */
  async receive(system: string, request: Request): Promise<string> {
    const connector = this.#connectors[system];
    if (!connector) throw new Refused('Unknown app');
    const greeting = connector.greeting?.(request);
    if (greeting !== undefined) return greeting;
    const connections = await this.#db.as({}, (tx) =>
      tx.rows('select * from senses.receivers($1)', [system]),
    );
    for (const c of connections) {
      let received: ReturnType<Connector['receive']>;
      try {
        received = connector.receive(request, await this.#secret(connector, c.secret_ref));
      } catch (error) {
        if (error instanceof Refused) continue;
        throw error;
      }
      if (received.changes.length && c.status !== 'off' && c.status !== 'paused')
        await this.#db.as({}, (tx) => take(tx, connector, c.id, received.changes));
      return received.reply ?? '';
    }
    throw new Refused('No connection fits this signature');
  }
}

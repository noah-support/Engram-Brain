import type { Tx } from '@mineness/brainstem';

export const list = (tx: Tx) => tx.rows('select * from senses.connection_state()');
export const spaces = (tx: Tx, id: string) =>
  tx.rows(
    'select id, name, external_ref, is_private, status, access_checked_at from senses.connection_space where connection_id = $1 order by lower(name)',
    [id],
  );
/** Which parts of an app belong to which regions. A part without a region is not read. */
export const bindings = (tx: Tx, id: string) =>
  tx.rows(
    `select b.id, b.part, b.selector, b.region_id, r.name as region, b.approved_at from senses.region_binding b
     left join cortex.region r on r.id = b.region_id where b.connection_id = $1 order by b.part, b.selector, r.name`,
    [id],
  );
export const add = (
  tx: Tx,
  c: { system: string; name: string; mode: string; secretRef: string | null; why: string },
) =>
  tx.value('select senses.add_connection($1, $2, $3, $4, $5)', [
    c.system,
    c.name,
    c.mode,
    c.secretRef,
    c.why,
  ]);
export const setStatus = (tx: Tx, id: string, status: 'active' | 'paused') =>
  tx.rows('select senses.set_connection_status($1, $2)', [id, status]);
export const bind = (
  tx: Tx,
  b: { connection: string; part: string; selector: string; region: string; why: string },
) =>
  tx.value('select senses.bind_region($1, $2, $3, $4, $5)', [
    b.connection,
    b.part,
    b.selector,
    b.region,
    b.why,
  ]);
export const unbind = (tx: Tx, id: string) => tx.rows('select senses.unbind_region($1)', [id]);
/** Puts what failed back in the queue. */
export const retry = (tx: Tx, id: string) => tx.value('select senses.retry_failed($1)', [id]);

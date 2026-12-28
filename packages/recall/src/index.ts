import type { Row, Tx } from '@engram/brainstem';

export const dashboard = (tx: Tx, region: string | null) => tx.value('select recall.dashboard($1)', [region]);
export const notifications = (tx: Tx) =>
  tx.rows(
    `select id, kind, subject_id, created_at, read_at, case when kind = 'secret_found' then senses.link_to(subject_id) end as link
     from brainstem.notification order by created_at desc limit 50`,
  );
export const markRead = (tx: Tx) =>
  tx.rows('update brainstem.notification set read_at = now() where read_at is null');

const shown = `m.id, m.number, m.content, m.status, m.warnings, m.changed_at, m.valid_from, a.name as attribute,
  -- The name it was joined into, unless this person may not see that one.
  coalesce(joined.id, own.id) as entity_id, coalesce(joined.name, own.name) as entity,
  t.name as type`;
const joins = `join hippocampus.attribute a on a.id = m.attribute_id join hippocampus.entity_type t on t.id = a.entity_type_id
  join hippocampus.entity own on own.id = m.entity_id left join hippocampus.entity joined on joined.id = hippocampus.root(m.entity_id)`;

/** Row security applies to what the function finds as well. */
export const search = (tx: Tx, words: string, entity: string | null) =>
  tx.rows(
    `select ${shown} from recall.find_memories($1, $2) with ordinality f(id, place)
     join hippocampus.memory m on m.id = f.id ${joins} order by f.place`,
    [words, entity],
  );
export async function memory(tx: Tx, id: string) {
  const m: Row | undefined = await tx.one(
    `select ${shown}, hippocampus.can_correct(m.id) as can_correct from hippocampus.memory m ${joins} where m.id = $1`,
    [id],
  );
  return m && { ...m, id, evidence: await tx.rows('select * from hippocampus.evidence($1)', [id]) };
}
export async function entity(tx: Tx, id: string) {
  const e = await tx.one(
    `select e.id, e.name, t.name as type, e.merged_into_id, hippocampus.may_merge(e.id) as can_merge
     from hippocampus.entity e join hippocampus.entity_type t on t.id = e.entity_type_id where e.id = $1`,
    [id],
  );
  if (!e) return undefined;
  // Only names of things this person sees something about: row security on the table takes care of that.
  const parts = await tx.rows(
    `select id, name, hippocampus.may_merge(id) as can_split from hippocampus.entity where merged_into_id = $1 order by name`,
    [id],
  );
  const others = await tx.rows(
    `select id, name from hippocampus.entity where merged_into_id is null and id <> $1
       and entity_type_id = (select entity_type_id from hippocampus.entity where id = $1) order by lower(name) limit 200`,
    [id],
  );
  return { ...e, parts, others: e.can_merge ? others : [], memories: await search(tx, '', id) };
}

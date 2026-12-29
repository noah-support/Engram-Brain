import type { Tx } from '@mineness/brainstem';

export async function types(tx: Tx) {
  const list = await tx.rows(
    `select t.id, t.name, t.definition, t.status, t.keep_state, o.name as owner, t.owner_id = barrier.me() as mine,
       hippocampus.can_manage_type(t.id) as can_manage,
       (select count(*) from hippocampus.entity e where e.entity_type_id = t.id) as entities
     from hippocampus.entity_type t left join barrier.principal o on o.id = t.owner_id where t.status <> 'merged' order by lower(t.name)`,
  );
  const attributes = await tx.rows(
    `select a.id, a.name, a.definition, a.kind, a.entity_type_id, a.value_type, a.target_type_id, a.inverse_name,
       a.single_value, a.keep_level, a.is_sensitive, a.region_id, r.name as region,
       a.region_id is not null and a.owner_id is null as is_new,
       hippocampus.can_manage_type(a.entity_type_id) or a.owner_id = barrier.me() or a.region_id in (select cortex.my_regions('manage')) as can_manage
     from hippocampus.attribute a left join cortex.region r on r.id = a.region_id where a.merged_into_id is null order by lower(a.name)`,
  );
  return list.map((t) => ({ ...t, attributes: attributes.filter((a) => a.entity_type_id === t.id) }));
}
export const proposeType = (tx: Tx, name: string, definition: string, owner: string) =>
  tx.value('select hippocampus.propose_type($1, $2, $3)', [name, definition, owner]);
export const approveType = (tx: Tx, id: string) => tx.rows('select hippocampus.approve_type($1)', [id]);
export const saveAttribute = (tx: Tx, id: string | null, data: Record<string, unknown>) =>
  tx.value('select hippocampus.save_attribute($1, $2)', [id, JSON.stringify(data)]);
/** The two become one. Nothing moves, so splitting them puts everything back. */
export const merge = (tx: Tx, from: string, into: string) =>
  tx.rows('select hippocampus.merge_entity($1, $2)', [from, into]);
export const split = (tx: Tx, id: string) => tx.rows('select hippocampus.split_entity($1)', [id]);
/** The fact was about someone or something else. */
export const moveMemory = (tx: Tx, id: string, to: string) =>
  tx.value('select hippocampus.move_memory($1, $2)', [id, to]);

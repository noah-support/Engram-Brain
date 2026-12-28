import type { Tx } from '@engram/brainstem';

export async function types(tx: Tx) {
  const list = await tx.rows(
    `select t.id, t.name, t.definition, t.status, t.keep_state, o.name as owner, t.owner_id = barrier.me() as mine,
       hippocampus.can_manage_type(t.id) as can_manage,
       (select count(*) from hippocampus.entity e where e.entity_type_id = t.id) as entities
     from hippocampus.entity_type t left join barrier.principal o on o.id = t.owner_id where t.status <> 'merged' order by lower(t.name)`,
  );
  const attributes = await tx.rows(
    `select a.id, a.name, a.definition, a.kind, a.entity_type_id, a.value_type, a.target_type_id, a.inverse_name,
       a.single_value, a.keep_level, a.is_sensitive, a.region_id, r.name as region
     from hippocampus.attribute a left join cortex.region r on r.id = a.region_id where a.merged_into_id is null order by lower(a.name)`,
  );
  return list.map((t) => ({ ...t, attributes: attributes.filter((a) => a.entity_type_id === t.id) }));
}
export const proposeType = (tx: Tx, name: string, definition: string, owner: string) =>
  tx.value('select hippocampus.propose_type($1, $2, $3)', [name, definition, owner]);
export const approveType = (tx: Tx, id: string) => tx.rows('select hippocampus.approve_type($1)', [id]);
export const saveAttribute = (tx: Tx, id: string | null, data: Record<string, unknown>) =>
  tx.value('select hippocampus.save_attribute($1, $2)', [id, JSON.stringify(data)]);

import type { Tx } from '@mineness/brainstem';

export const slotTypes = ['knowledge', 'skill', 'rule', 'case', 'people', 'goal', 'vocabulary'] as const;

export const regions = (tx: Tx) =>
  tx.rows(
    `select r.id, r.name, r.is_sensitive, r.owner_accepted_at is not null as has_owner,
       -- Someone without access to the region above does not learn that it exists.
       (select u.id from cortex.region u where u.id = r.parent_id) as parent_id,
       o.name as owner, o.id as owner_id, d.name as deputy, d.id as deputy_id,
       r.id in (select cortex.my_regions('read')) as can_read, r.id in (select cortex.my_regions('edit')) as can_edit,
       r.id in (select cortex.my_regions('manage')) as can_manage
     from cortex.region r left join barrier.principal o on o.id = r.owner_id left join barrier.principal d on d.id = r.deputy_id
     order by lower(r.name)`,
  );

export const schemas = (tx: Tx) =>
  tx.rows(
    `select k.id, k.region_id, k.name, k.use_when, k.applies_to, o.name as owner, t.name as topic,
       (select count(*) from cortex.slot s where s.schema_id = k.id and s.content_md <> '') as filled,
       (select max(s.changed_at) from cortex.slot s where s.schema_id = k.id) as changed_at
     from cortex.schema k left join barrier.principal o on o.id = k.owner_id left join cortex.topic t on t.id = k.topic_id
     where k.status = 'active' order by lower(k.name)`,
  );

export async function schema(tx: Tx, id: string) {
  const found = await tx.one(
    `select k.id, k.region_id, r.name as region, k.name, k.use_when, k.applies_to, k.status, k.created_at, o.name as owner,
       k.region_id in (select cortex.my_regions('edit')) as can_edit
     from cortex.schema k left join cortex.region r on r.id = k.region_id left join barrier.principal o on o.id = k.owner_id
     where k.id = $1`,
    [id],
  );
  if (!found) return null;
  const slots = await tx.rows(
    `select s.id, s.slot_type, s.name, s.content_md, s.version, s.changed_at, s.locked_at, l.name as locked_by, s.review_by,
       cortex.can_slot(s.id, 'edit') as can_edit
     from cortex.slot s left join barrier.principal l on l.id = s.locked_by_id where s.schema_id = $1
     order by array_position(array['knowledge', 'skill', 'rule', 'case', 'people', 'goal', 'vocabulary'], s.slot_type), lower(s.name)`,
    [id],
  );
  const suggestions = await tx.rows(
    `select i.id, i.slot_id, i.base_version, i.proposed_content, i.created_at, p.name as by, i.suggested_by_id = barrier.me() as mine
     from cortex.review_item i left join barrier.principal p on p.id = i.suggested_by_id
     where i.status = 'open' and i.reason = 'suggestion' and i.slot_id = any ($1) order by i.created_at`,
    [slots.map((s) => s.id)],
  );
  return { ...found, id: found.id as string, slots, suggestions };
}

export const slotHistory = (tx: Tx, slot: string) =>
  tx.rows(
    `select t.version, t.content_md, t.created_at, p.name as by from cortex.slot_trace t
     left join barrier.principal p on p.id = t.changed_by_id where t.slot_id = $1 order by t.version desc limit 100`,
    [slot],
  );

export const createRegion = (tx: Tx, name: string, parent: string | null, sensitive: boolean) =>
  tx.value('select cortex.create_region($1, $2, $3)', [name, parent, sensitive]);
export const renameRegion = (tx: Tx, id: string, name: string) =>
  tx.rows('select cortex.rename_region($1, $2)', [id, name]);
export const proposeOwner = (tx: Tx, region: string, owner: string, deputy: string | null, why: string) =>
  tx.value('select cortex.propose_owner($1, $2, $3, $4)', [region, owner, deputy, why]);
export const createSchema = (
  tx: Tx,
  s: { region: string; name: string; useWhen: string; appliesTo?: string | null },
) =>
  tx.value('select cortex.create_schema($1, $2, $3, $4)', [s.region, s.name, s.useWhen, s.appliesTo ?? null]);
export const createSlot = (tx: Tx, schemaId: string, type: string, name: string) =>
  tx.value('select cortex.create_slot($1, $2, $3)', [schemaId, type, name]);
export const saveSlot = (tx: Tx, slot: string, baseVersion: number, text: string) =>
  tx.value<number>('select cortex.save_slot($1, $2, $3)', [slot, baseVersion, text]);
export const releaseSlot = (tx: Tx, slot: string) => tx.rows('select cortex.release_slot($1)', [slot]);
export const suggest = (tx: Tx, slot: string, text: string) =>
  tx.value('select cortex.suggest($1, $2)', [slot, text]);
export const decideSuggestion = (tx: Tx, id: string, accept: boolean) =>
  tx.rows('select cortex.decide_suggestion($1, $2)', [id, accept]);

import type { Database, Row, Tx } from '@mineness/brainstem';

export const dashboard = (tx: Tx, region: string | null) => tx.value('select recall.dashboard($1)', [region]);
export const notifications = (tx: Tx) =>
  tx.rows(
    `select id, kind, subject_id, created_at, read_at, case when kind = 'secret_found' then senses.link_to(subject_id) end as link
     from brainstem.notification order by created_at desc limit 50`,
  );
export const markRead = (tx: Tx) =>
  tx.rows('update brainstem.notification set read_at = now() where read_at is null');
export const countUnread = (tx: Tx) =>
  tx.value<number>('select count(*)::int from brainstem.notification where read_at is null');

const mailTexts: Record<string, [subject: string, text: string, page: string]> = {
  to_decide: [
    'Something waits for your decision',
    'Someone asked for something that you can approve or refuse.',
    '/people?tab=requests',
  ],
  approved: ['Your request is approved', 'What you asked for is approved.', '/people?tab=requests'],
  refused: ['Your request is refused', 'What you asked for is refused.', '/people?tab=requests'],
  got_access: ['You have new access', 'You can now read more.', '/explore'],
  now_owner: ['You own a region', 'You now decide who may read this part of the company.', '/people'],
  now_admin: ['You are an admin', 'You now help to manage this installation.', '/people'],
  secret_found: [
    'A password or key was posted',
    'Someone posted a password, key or card number in a connected app. It was not kept here, but the app still shows it.',
    '/account',
  ],
};
/** Sends news by mail. The mail never says what it is about, because a mailbox has other rules than Mineness. */
export async function mailNews(
  db: Database,
  parts: {
    url: string;
    product: string;
    send: (to: string, subject: string, text: string) => Promise<void>;
    failed?: (error: Error) => void;
  },
): Promise<number> {
  const mails = await db.as({}, (tx) => tx.rows('select * from brainstem.take_mails()'));
  let sent = 0;
  for (const m of mails) {
    const [subject, text, page] = mailTexts[m.kind]!;
    try {
      await parts.send(m.email, `${parts.product}: ${subject}`, `${text}\n\n${parts.url}${page}`);
      sent++;
    } catch (error) {
      parts.failed?.(error as Error);
      // An address that the mail server refuses for good is not tried again.
      if (!((error as { responseCode?: number }).responseCode! >= 500))
        await db.as({}, (tx) => tx.rows('select brainstem.mail_later($1)', [m.id]));
    }
  }
  return sent;
}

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

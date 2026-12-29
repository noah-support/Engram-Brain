import type { Tx } from '@mineness/brainstem';

export const me = (tx: Tx) => tx.value('select barrier.whoami()');

export const people = (tx: Tx, search: string, after: string | null, limit = 50) =>
  tx.rows(
    `select id, name, email, status from barrier.principal
     where type = 'user' and ($1 = '' or strpos(lower(name || ' ' || coalesce(email, '')), lower($1)) > 0)
       and ($2::uuid is null or (lower(name), id) > (select lower(name), id from barrier.principal where id = $2))
     order by lower(name), id limit $3`,
    [search, after, limit],
  );

/** The few people someone most likely means, for a field where you choose a person. */
export const likelyPeople = (tx: Tx, search: string, except: string[], limit = 5) =>
  tx.rows('select * from barrier.likely_people($1, $2, $3)', [search, except, limit]);

export const groups = (tx: Tx) => tx.rows('select * from barrier.group_sizes()');
export const admins = (tx: Tx) => tx.rows('select * from barrier.admins()');
export const invite = (tx: Tx, email: string, name: string) =>
  tx.value('select barrier.invite_person($1, $2)', [email, name]);
export const makeAdmin = (tx: Tx, person: string, kinds: string[], why: string) =>
  tx.value('select barrier.make_admin($1, $2, $3)', [person, kinds, why]);
export const endAdmin = (tx: Tx, person: string, kind: string) =>
  tx.rows('select barrier.end_admin($1, $2)', [person, kind]);

/** Who may read, edit or manage a region, and since when. */
export const regionAccess = (tx: Tx, region: string) =>
  tx.rows(
    `select g.id, g.permission, g.confirmed_at, g.expires_at, p.id as person_id, p.name as person, r.name as "group"
     from barrier."grant" g left join barrier.principal p on p.id = g.principal_id left join barrier.role r on r.id = g.role_id
     where g.region_id = $1 order by coalesce(p.name, r.name)`,
    [region],
  );

export const myAccess = (tx: Tx) =>
  tx.rows(
    `select g.id, g.permission, g.confirmed_at, g.expires_at, r.name as region, r.id as region_id
     from barrier."grant" g join cortex.region r on r.id = g.region_id
     where g.principal_id = barrier.me() order by r.name`,
  );

export interface NewAccess {
  region: string;
  person?: string | null;
  group?: string | null;
  permission: 'read' | 'edit' | 'approve' | 'manage';
  until?: string | null;
  why: string;
}
export const giveAccess = (tx: Tx, a: NewAccess) =>
  tx.value<'done' | 'waiting'>('select barrier.give_access($1, $2, $3, $4, $5, $6)', [
    a.region,
    a.person ?? null,
    a.group ?? null,
    a.permission,
    a.until ?? null,
    a.why,
  ]);
export const endAccess = (tx: Tx, id: string) => tx.rows('select barrier.end_access($1)', [id]);
export const requestAccess = (tx: Tx, words: string) => tx.rows('select barrier.request_access($1)', [words]);
export const passOn = (tx: Tx, request: string, region: string) =>
  tx.rows('select barrier.pass_on($1, $2)', [request, region]);
export const decide = (tx: Tx, id: string, approve: boolean) =>
  tx.rows('select barrier.decide($1, $2)', [id, approve]);

/** What this person can decide, and what they asked for themselves. */
export const approvals = (tx: Tx) =>
  tx.rows(
    `select a.id, a.action, a.reason, a.payload, a.status, a.created_at, a.expires_at, a.needs, a.region_id,
       q.name as asked_by, d.name as decided_by, r.name as region, s.name as person,
       barrier.can_decide(a) as can_decide, barrier.waits_for(a.id) as waits_for, a.requested_by_id = barrier.me() as mine
     from barrier.approval a join barrier.principal q on q.id = a.requested_by_id
     left join barrier.principal d on d.id = a.approved_by_id left join cortex.region r on r.id = a.region_id
     left join barrier.principal s on s.id = coalesce(a.payload ->> 'principal_id', a.payload ->> 'owner_id')::uuid
     order by a.status = 'open' desc, a.created_at desc limit 200`,
  );

/** What still waits for each region, for its owner and for admins. */
export const regionRequests = (tx: Tx) => tx.rows('select * from barrier.region_requests()');
export const countToDecide = (tx: Tx) =>
  tx.value<number>('select count(*)::int from barrier.approval a where barrier.can_decide(a)');

export const audit = (tx: Tx, before: string | null, person: string | null) =>
  tx.rows('select * from barrier.audit_lines($1, $2)', [before, person]);
/** What one person read is only visible after someone else agreed. */
export const askLookUp = (tx: Tx, person: string, why: string) =>
  tx.value('select barrier.ask_look_up($1, $2)', [person, why]);
export const auditProblems = (tx: Tx) => tx.rows('select * from barrier.audit_check()');

/** Who saw which item, and when. The text itself is never recorded. */
export const recordRead = (tx: Tx, table: string, id: string) =>
  tx.rows('select barrier.audit($1, $2, $3)', ['read', table, id]);

export const isStrong = (tx: Tx) => tx.value<boolean>('select barrier.is_strong()');
export const sessions = (tx: Tx) => tx.rows('select * from barrier.my_sessions()');
export const endSession = (tx: Tx, id: string) => tx.rows('select barrier.end_session($1)', [id]);
export const savePreferences = (tx: Tx, preferences: Record<string, unknown>) =>
  tx.rows('select barrier.save_preferences($1)', [JSON.stringify(preferences)]);

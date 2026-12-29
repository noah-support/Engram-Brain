import type { Database, Tx } from '@mineness/brainstem';
import { z } from 'zod';

/**
 * SCIM 2.0, as used by Microsoft Entra ID, Okta and others: the company directory tells us at once
 * who joins, who leaves and who is in which group.
 */
const schemas = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
};
const bool = z.union([z.boolean(), z.string().transform((s) => s.toLowerCase() === 'true')]);
const User = z.object({
  externalId: z.string().min(1).optional(),
  userName: z.string().min(1),
  displayName: z.string().optional(),
  name: z
    .object({
      formatted: z.string().optional(),
      givenName: z.string().optional(),
      familyName: z.string().optional(),
    })
    .optional(),
  emails: z.array(z.object({ value: z.string(), primary: bool.optional() })).optional(),
  active: bool.default(true),
});
const Group = z.object({
  externalId: z.string().min(1).optional(),
  displayName: z.string().min(1),
  members: z.array(z.object({ value: z.uuid() })).default([]),
});
const Patch = z.object({
  Operations: z
    .array(
      z.object({
        op: z
          .string()
          .toLowerCase()
          .pipe(z.enum(['add', 'replace', 'remove'])),
        path: z.string().optional(),
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(1000),
});

export interface Answer {
  status: number;
  body?: unknown;
}
const fail = (status: number, detail: string): Answer => ({
  status,
  body: { schemas: [schemas.error], status: String(status), detail },
});
const showUser = (r: any) => ({
  schemas: [schemas.user],
  id: r.id,
  externalId: r.external_ref ?? undefined,
  userName: r.email,
  displayName: r.name,
  emails: [{ value: r.email, primary: true }],
  active: r.status === 'active',
  meta: { resourceType: 'User' },
});
const showGroup = (r: any) => ({
  schemas: [schemas.group],
  id: r.id,
  externalId: r.directory_group_id,
  displayName: r.name,
  members: r.members,
  meta: { resourceType: 'Group' },
});
const userColumns = 'select id, name, email, external_ref, status from barrier.principal';
const groupColumns = `select r.id, r.name, r.directory_group_id, coalesce((select jsonb_agg(jsonb_build_object('value', m.principal_id))
  from barrier.principal_role m where m.role_id = r.id), '[]') as members from barrier.role r`;
const isId = (s: string) => z.uuid().safeParse(s).success;

async function saveUser(tx: Tx, input: unknown, existing?: any) {
  const u = User.parse(input);
  const email = (u.emails?.find((e) => e.primary) ?? u.emails?.[0])?.value ?? u.userName;
  const name =
    u.displayName ||
    u.name?.formatted ||
    [u.name?.givenName, u.name?.familyName].filter(Boolean).join(' ') ||
    email;
  const ref = existing?.external_ref ?? u.externalId ?? u.userName;
  const id = await tx.value('select barrier.sync_person($1, $2, $3, $4)', [
    ref,
    email.toLowerCase(),
    name,
    u.active,
  ]);
  return showUser(await tx.one(`${userColumns} where id = $1`, [id]));
}
async function saveGroup(tx: Tx, input: unknown, existing?: any) {
  const g = Group.parse(input);
  const ref = existing?.directory_group_id ?? g.externalId ?? g.displayName;
  const id = await tx.value('select barrier.sync_group($1, $2, $3)', [
    ref,
    g.displayName,
    g.members.map((m) => m.value),
  ]);
  return showGroup(await tx.one(`${groupColumns} where r.id = $1`, [id]));
}

/** Applies a PATCH to the SCIM form of a user or group, after which it is saved as a whole. */
export function applyPatch(current: Record<string, any>, input: unknown): Record<string, any> {
  const next = structuredClone(current);
  for (const { op, path, value } of Patch.parse(input).Operations) {
    const member = path?.match(/^members\[value eq "([^"]+)"\]$/i)?.[1];
    if (member) {
      if (op === 'remove') next.members = next.members.filter((m: any) => m.value !== member);
    } else if (path?.toLowerCase() === 'members') {
      const given = (Array.isArray(value) ? value : value ? [value] : []) as { value: string }[];
      const ids = new Set(given.map((m) => m.value));
      if (op === 'replace') next.members = given;
      else if (op === 'add') next.members = [...next.members.filter((m: any) => !ids.has(m.value)), ...given];
      else next.members = given.length ? next.members.filter((m: any) => !ids.has(m.value)) : [];
    } else if (path && /^emails(\[|\.|$)/i.test(path)) {
      if (op !== 'remove') next.emails = Array.isArray(value) ? value : [{ value, primary: true }];
    } else if (path && /^name\./i.test(path)) {
      // The display name is what we show.
    } else if (path) {
      const key = Object.keys(next).find((k) => k.toLowerCase() === path.toLowerCase()) ?? path;
      if (op !== 'remove') next[key] = value;
    } else if (value && typeof value === 'object') {
      Object.assign(next, value);
    }
  }
  // Without this the old address would win from a new user name.
  if (next.userName !== current.userName && JSON.stringify(next.emails) === JSON.stringify(current.emails))
    delete next.emails;
  return next;
}

export async function scim(
  db: Database,
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
): Promise<Answer> {
  const [kind, id] = path.replace(/^\/+/, '').split('/');
  if (method === 'GET' && kind === 'ServiceProviderConfig')
    return {
      status: 200,
      body: {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults: 200 },
        changePassword: { supported: false },
        sort: { supported: false },
        etag: { supported: false },
        authenticationSchemes: [
          { type: 'oauthbearertoken', name: 'Bearer token', description: 'The key from the setup' },
        ],
      },
    };
  if (kind !== 'Users' && kind !== 'Groups') return fail(404, 'Not found');
  const users = kind === 'Users';
  if (id && !isId(id)) return fail(404, 'Not found');
  try {
    return await db.as({}, async (tx) => {
      const columns = users ? userColumns : groupColumns;
      const idColumn = users ? 'id' : 'r.id';
      const show: (row: any) => unknown = users ? showUser : showGroup;
      const existing = id ? await tx.one(`${columns} where ${idColumn} = $1`, [id]) : undefined;
      if (id && !existing) return fail(404, 'Not found');

      if (method === 'GET' && id) return { status: 200, body: show(existing) };
      if (method === 'GET') {
        const filter = query.get('filter')?.match(/^(\w+) eq "([^"]*)"$/i);
        if (query.get('filter') && !filter) return fail(400, 'This filter is not supported');
        const field = filter?.[1]?.toLowerCase();
        const column = users
          ? { username: 'lower(email)', externalid: 'external_ref' }[field ?? '']
          : { displayname: 'lower(r.name)', externalid: 'r.directory_group_id' }[field ?? ''];
        if (filter && !column) return fail(400, 'This filter is not supported');
        const where = filter ? `where ${column} = $1` : 'where $1::text is null';
        const wanted = filter ? (field === 'externalid' ? filter[2] : filter[2]!.toLowerCase()) : null;
        const start = Math.max(1, Number(query.get('startIndex')) || 1);
        const size = Math.min(200, Math.max(0, Number(query.get('count') ?? 100) || 0));
        const total = await tx.value(`select count(*) from (${columns} ${where}) x`, [wanted]);
        const rows = await tx.rows(`${columns} ${where} order by ${idColumn} limit $2 offset $3`, [
          wanted,
          size,
          start - 1,
        ]);
        return {
          status: 200,
          body: {
            schemas: [schemas.list],
            totalResults: total,
            startIndex: start,
            itemsPerPage: rows.length,
            Resources: rows.map(show),
          },
        };
      }
      const save = users ? saveUser : saveGroup;
      if (method === 'POST' && !id) {
        if (users) {
          const u = User.parse(body);
          const known = await tx.one(`${userColumns} where external_ref = $1`, [u.externalId ?? u.userName]);
          if (known) return fail(409, 'This user already exists');
        }
        return { status: 201, body: await save(tx, body) };
      }
      if (method === 'PUT' && id) return { status: 200, body: await save(tx, body, existing) };
      if (method === 'PATCH' && id)
        return {
          status: 200,
          body: await save(tx, applyPatch(show(existing) as Record<string, any>, body), existing),
        };
      if (method === 'DELETE' && id) {
        if (users)
          await tx.value('select barrier.sync_person($1, $2, $3, false)', [
            existing!.external_ref ?? existing!.email,
            existing!.email,
            existing!.name,
          ]);
        else await tx.value('select barrier.remove_group($1)', [existing!.directory_group_id]);
        return { status: 204 };
      }
      return fail(405, 'Not supported');
    });
  } catch (error) {
    if (error instanceof z.ZodError) return fail(400, 'This request is not complete');
    if ((error as { code?: string }).code === '23505') return fail(409, 'This already exists');
    throw error;
  }
}

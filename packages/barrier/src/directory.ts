import { createSign } from 'node:crypto';
import type { Database } from '@mineness/brainstem';
import { z } from 'zod';

/** A direct look at the company directory, every few minutes, for when SCIM is slow or not available. */
export interface DirectoryPerson {
  ref: string;
  email: string;
  name: string;
  active: boolean;
}
export interface DirectoryGroup {
  ref: string;
  name: string;
  /** The ref of each member. */
  members: string[];
}
export interface Directory {
  people(): Promise<DirectoryPerson[]>;
  groups(): Promise<DirectoryGroup[]>;
}

const Key = z.object({ client_email: z.string(), private_key: z.string() });
type Fetch = typeof fetch;

async function readJson(f: Fetch, url: string, init: RequestInit): Promise<any> {
  const response = await f(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The directory answered ${response.status}`);
  return response.json();
}

/** Google Workspace, through a service account that may only read users and groups. */
export function googleDirectory(options: { key: string; actAs: string; fetch?: Fetch }): Directory {
  const f = options.fetch ?? fetch;
  let token: { value: string; until: number } | undefined;
  async function access() {
    if (token && token.until > Date.now()) return token.value;
    const key = Key.parse(JSON.parse(options.key));
    const now = Math.floor(Date.now() / 1000);
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const scopes = ['user', 'group', 'group.member'].map(
      (s) => `https://www.googleapis.com/auth/admin.directory.${s}.readonly`,
    );
    const claim = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
      iss: key.client_email,
      sub: options.actAs,
      scope: scopes.join(' '),
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })}`;
    const assertion = `${claim}.${createSign('RSA-SHA256').update(claim).sign(key.private_key, 'base64url')}`;
    const answer = await readJson(f, 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    token = { value: answer.access_token, until: Date.now() + (answer.expires_in - 120) * 1000 };
    return token.value;
  }
  async function all(path: string, field: string): Promise<any[]> {
    const items: any[] = [];
    let page = '';
    do {
      const url = `https://admin.googleapis.com/admin/directory/v1/${path}${path.includes('?') ? '&' : '?'}maxResults=200${page && `&pageToken=${encodeURIComponent(page)}`}`;
      const answer = await readJson(f, url, { headers: { authorization: `Bearer ${await access()}` } });
      items.push(...(answer[field] ?? []));
      page = answer.nextPageToken ?? '';
    } while (page);
    return items;
  }
  return {
    people: async () =>
      (await all('users?customer=my_customer', 'users')).map((u) => ({
        ref: `google:${u.id}`,
        email: u.primaryEmail,
        name: u.name?.fullName ?? u.primaryEmail,
        active: !u.suspended && !u.archived,
      })),
    groups: async () => {
      const groups: DirectoryGroup[] = [];
      for (const g of await all('groups?customer=my_customer', 'groups')) {
        const members = await all(`groups/${g.id}/members?includeDerivedMembership=true`, 'members');
        groups.push({
          ref: `google:${g.id}`,
          name: g.name,
          members: members.filter((m) => m.type === 'USER').map((m) => `google:${m.id}`),
        });
      }
      return groups;
    },
  };
}

/** Microsoft Entra ID, through an app registration that may only read users and groups. */
export function microsoftDirectory(options: {
  tenant: string;
  clientId: string;
  secret: string;
  fetch?: Fetch;
}): Directory {
  const f = options.fetch ?? fetch;
  let token: { value: string; until: number } | undefined;
  async function access() {
    if (token && token.until > Date.now()) return token.value;
    const answer = await readJson(
      f,
      `https://login.microsoftonline.com/${encodeURIComponent(options.tenant)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: options.clientId,
          client_secret: options.secret,
          scope: 'https://graph.microsoft.com/.default',
        }),
      },
    );
    token = { value: answer.access_token, until: Date.now() + (answer.expires_in - 120) * 1000 };
    return token.value;
  }
  async function all(path: string): Promise<any[]> {
    const items: any[] = [];
    let url: string | undefined = `https://graph.microsoft.com/v1.0/${path}`;
    while (url) {
      if (!url.startsWith('https://graph.microsoft.com/'))
        throw new Error('The directory gave a strange next page');
      const answer: any = await readJson(f, url, { headers: { authorization: `Bearer ${await access()}` } });
      items.push(...answer.value);
      url = answer['@odata.nextLink'];
    }
    return items;
  }
  return {
    people: async () =>
      (await all('users?$select=id,displayName,mail,userPrincipalName,accountEnabled,userType&$top=999'))
        .filter((u) => u.userType !== 'Guest')
        .map((u) => ({
          ref: `microsoft:${u.id}`,
          email: u.mail ?? u.userPrincipalName,
          name: u.displayName,
          active: u.accountEnabled,
        })),
    groups: async () => {
      const groups: DirectoryGroup[] = [];
      for (const g of await all('groups?$select=id,displayName&$top=999')) {
        const members = await all(
          `groups/${g.id}/transitiveMembers/microsoft.graph.user?$select=id&$top=999`,
        );
        groups.push({
          ref: `microsoft:${g.id}`,
          name: g.displayName,
          members: members.map((m) => `microsoft:${m.id}`),
        });
      }
      return groups;
    },
  };
}

/** Everything in one transaction: a half answer changes nothing. */
export async function syncDirectory(
  db: Database,
  directory: Directory,
): Promise<{ people: number; groups: number; blocked: number }> {
  const people = await directory.people();
  const groups = await directory.groups();
  if (people.length === 0) throw new Error('The directory gave no people');
  return db.as({}, async (tx) => {
    const ids = new Map<string, string>();
    for (const p of people)
      ids.set(
        p.ref,
        await tx.value('select barrier.sync_person($1, $2, $3, $4)', [
          p.ref,
          p.email.toLowerCase(),
          p.name,
          p.active,
        ]),
      );
    const blocked = await tx.value<number>('select barrier.disable_missing($1)', [people.map((p) => p.ref)]);
    for (const g of groups)
      await tx.value('select barrier.sync_group($1, $2, $3)', [
        g.ref,
        g.name,
        g.members.map((m) => ids.get(m)).filter(Boolean),
      ]);
    const known = new Set(groups.map((g) => g.ref));
    for (const old of await tx.rows('select directory_group_id as ref from barrier.role'))
      if (/^(google|microsoft):/.test(old.ref) && !known.has(old.ref))
        await tx.value('select barrier.remove_group($1)', [old.ref]);
    return { people: people.length, groups: groups.length, blocked };
  });
}

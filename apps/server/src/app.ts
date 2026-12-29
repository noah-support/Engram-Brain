import { timingSafeEqual } from 'node:crypto';
import * as cortex from '@mineness/association-cortex';
import {
  Allowed,
  access,
  type Directory,
  hash,
  type Login,
  LoginError,
  MailSettings,
  NewPassword,
  type PasswordLogin,
  safePath,
  scim,
} from '@mineness/barrier';
import {
  type Database,
  type KeyStore,
  type Log,
  product,
  type Tx,
  version,
  type Who,
} from '@mineness/brainstem';
import { Refused } from '@mineness/connector-kit';
import * as hippocampus from '@mineness/hippocampus';
import {
  accessTo,
  knowsPrice,
  needsAddress,
  providers,
  tryModel,
  WorkSettings,
  works,
} from '@mineness/orchestrator';
import * as recall from '@mineness/recall';
import { connections, type Thalamus } from '@mineness/senses';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { routePath } from 'hono/route';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { rateLimit } from './rate-limit.ts';

export interface Parts {
  /** Only for tests: how the AI provider is reached. */
  fetcher?: typeof fetch;
  db: Database;
  /** Connects as the database user that may only sync people and groups. */
  directoryDb: Database;
  keys: KeyStore;
  login: Login;
  /** Signing in with a password and a code. Only for testing. */
  passwords: PasswordLogin;
  log: Log;
  url: string;
  scimToken?: string;
  directory?: Directory;
  thalamus: Thalamus;
}
type Env = { Variables: { who: Required<{ principalId: string; sessionId: string }>; requestId: string } };
type C = Context<Env>;

const id = z.uuid();
const name = z.string().trim().min(1).max(80);
const why = z.string().trim().max(500).default('');

/** What a refusal in the database means for the person who asked. */
const refusals: Record<string, 400 | 403 | 404 | 409> = {
  EG400: 400,
  EG403: 403,
  EG409: 409,
  '23505': 409,
  '23503': 400,
  '23514': 400,
  '22P02': 400,
};

export function createApp(p: Parts) {
  const app = new Hono<Env>();
  const secure = p.url.startsWith('https:');
  const cookieName = secure ? '__Host-engram' : 'engram';
  const tripName = secure ? '__Host-engram-trip' : 'engram-trip';
  const tryName = secure ? '__Host-engram-try' : 'engram-try';
  const cookie = { httpOnly: true, secure, sameSite: 'Lax', path: '/' } as const;

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
      xFrameOptions: 'DENY',
      referrerPolicy: 'same-origin',
      strictTransportSecurity: secure ? 'max-age=31536000' : false,
    }),
  );
  app.use(async (c, next) => {
    c.set('requestId', crypto.randomUUID());
    const start = performance.now();
    await next();
    c.header('x-request-id', c.get('requestId'));
    if (c.res.ok && (c.req.path === '/ready' || c.req.path === '/health')) return;
    // The route and not the address, because an address can hold what someone searched for.
    p.log.info({
      request: c.get('requestId'),
      method: c.req.method,
      route: routePath(c, -1),
      status: c.res.status,
      ms: Math.round(performance.now() - start),
    });
  });
  app.use(bodyLimit({ maxSize: 2_000_000 }));
  app.onError((error, c) => {
    const code = (error as { code?: string }).code ?? '';
    if (error instanceof z.ZodError)
      return c.json(
        { error: error.issues[0]?.message ?? 'This is not complete', field: error.issues[0]?.path.join('.') },
        400,
      );
    if (error instanceof LoginError) return c.json({ error: error.message }, 400);
    const status = refusals[code];
    if (status)
      return c.json(
        {
          error: code.startsWith('EG')
            ? error.message
            : code === '23505'
              ? 'This already exists'
              : 'This is not possible',
        },
        status,
      );
    p.log.error({
      request: c.get('requestId'),
      code,
      name: error.name,
      stack: code ? undefined : error.stack?.split('\n').slice(1, 6),
    });
    return c.json({ error: 'Something went wrong on our side', request: c.get('requestId') }, 500);
  });

  const read = async <T extends z.ZodType>(c: C, schema: T): Promise<z.infer<T>> =>
    schema.parse(await c.req.json().catch(() => ({})));
  const param = (c: C, key = 'id') => {
    const value = id.safeParse(c.req.param(key));
    if (!value.success)
      throw Object.assign(new Error('This does not exist or is not included'), { code: 'EG400' });
    return value.data;
  };
  const as = <T>(c: C, work: (tx: Tx) => Promise<T>) => p.db.as(c.get('who') as Who, work);
  const missing = (c: C) => c.json({ error: 'This does not exist or is not included' }, 404);

  ///////////////////////////////////////////////////////////////////////////// health

  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/ready', async (c) => {
    try {
      await p.db.as({}, (tx) => tx.value('select 1'));
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });
  app.get('/api/status', async (c) => {
    const start = performance.now();
    const parts: { name: string; ok: boolean; detail?: string }[] = [{ name: 'Portal', ok: true }];
    try {
      const beats = await p.db.as({}, (tx) =>
        tx.rows('select name, extract(epoch from now() - at)::int as age from brainstem.heartbeat'),
      );
      parts.push({ name: 'Database', ok: true, detail: `${Math.round(performance.now() - start)} ms` });
      const worker = beats.find((b) => b.name === 'worker');
      parts.push({ name: 'Background work', ok: !!worker && worker.age < 90 });
      const backup = beats.find((b) => b.name === 'backup');
      parts.push({ name: 'Backup', ok: !!backup && backup.age < 26 * 3600 });
    } catch {
      parts.push({ name: 'Database', ok: false });
    }
    return c.json({ product, version, parts });
  });

  ///////////////////////////////////////////////////////////////////////////// company directory

  const scimLimit = rateLimit(1200, 60_000);
  app.all('/scim/v2/*', async (c) => {
    const given = hash(c.req.header('authorization')?.replace(/^Bearer /i, '') ?? '');
    if (!p.scimToken || !timingSafeEqual(given, hash(p.scimToken)))
      return c.json({ detail: 'Not allowed' }, 401);
    if (!scimLimit('scim')) return c.json({ detail: 'Too many requests' }, 429);
    const url = new URL(c.req.url);
    const body = ['POST', 'PUT', 'PATCH'].includes(c.req.method)
      ? await c.req.json().catch(() => null)
      : undefined;
    const answer = await scim(
      p.directoryDb,
      c.req.method,
      url.pathname.slice('/scim/v2'.length),
      url.searchParams,
      body,
    );
    return new Response(answer.body ? JSON.stringify(answer.body) : null, {
      status: answer.status,
      headers: { 'content-type': 'application/scim+json' },
    });
  });

  ///////////////////////////////////////////////////////////////////////////// what apps send

  // Only saves. Reading happens later, so that the app gets its answer at once.
  app.post('/hooks/:system{[a-z0-9-]+}', async (c) => {
    const body = await c.req.text();
    try {
      const reply = await p.thalamus.receive(c.req.param('system'), {
        headers: c.req.raw.headers,
        body,
        now: new Date(),
      });
      return c.text(reply);
    } catch (error) {
      if (error instanceof Refused) return c.text('Not allowed', 401);
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        p.log.warn({ request: c.get('requestId'), problem: 'an app sent something unknown' });
        return c.text('Not understood', 400);
      }
      throw error;
    }
  });

  ///////////////////////////////////////////////////////////////////////////// signing in

  /** Behind the proxy of the installation, which sets this header itself. */
  const caller = (c: C) => c.req.header('x-real-ip') ?? 'direct';
  const loginLimit = rateLimit(60, 60_000);
  const setupLimit = rateLimit(10, 60_000);
  /** A request that changes something must come from our own pages. */
  app.use(async (c, next) => {
    if (['GET', 'HEAD'].includes(c.req.method) || /^\/(scim|hooks)\//.test(c.req.path)) return next();
    if (c.req.header('origin') !== p.url)
      return c.json({ error: 'This request comes from another site' }, 403);
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ error: 'Only JSON is accepted' }, 415);
    return next();
  });

  app.get('/api/setup', async (c) => {
    const state = await p.db.as({}, (tx) => tx.value('select brainstem.setup_state()'));
    return c.json({
      product,
      login: state.login,
      /** Only for testing, so the portal says so on every page. */
      password: await p.passwords.isOn(),
      mail: await p.passwords.hasMail(),
      needsAdmin: state.admins === 0,
      returnAddress: p.login.returnAddress,
    });
  });
  const code = z.string().trim().min(8).max(100);
  app.post('/api/setup/check', async (c) => {
    if (!setupLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(c, z.object({ code }));
    return c.json({
      valid: await p.db.as({}, (tx) => tx.value('select barrier.setup_code_valid($1)', [hash(input.code)])),
    });
  });
  app.post('/api/setup/login', async (c) => {
    if (!setupLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(
      c,
      z.object({
        code,
        issuer: z.url().trim(),
        clientId: z.string().trim().min(1),
        clientSecret: z.string().trim().min(1),
        domains: z.array(z.string().trim().toLowerCase()).min(1),
      }),
    );
    await p.login.connect(input.code, input);
    return c.json({ ok: true });
  });

  app.post('/api/setup/password', async (c) => {
    if (!setupLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(
      c,
      z.object({
        code,
        allowed: Allowed,
        mail: MailSettings.omit({ secretRef: true })
          .extend({ password: z.string().max(500).optional() })
          .optional(),
      }),
    );
    await p.passwords.connect(input.code, input.allowed, input.mail);
    return c.json({ ok: true });
  });

  // Signing in with a password: first the address and the password, then the code from the mail.
  const address = z.email().trim().toLowerCase().max(200);
  const tried = (c: C, token: string) => {
    setCookie(c, tryName, token, { ...cookie, sameSite: 'Strict', maxAge: 600 });
    return c.json({ ok: true });
  };
  app.post('/auth/password', async (c) => {
    if (!loginLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(c, z.object({ email: address, password: z.string().min(1).max(200) }));
    return tried(c, await p.passwords.start(input.email, input.password));
  });
  app.post('/auth/password/new', async (c) => {
    if (!loginLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(
      c,
      z.object({ email: address, name: z.string().trim().max(80).default(''), password: NewPassword }),
    );
    return tried(c, await p.passwords.startNew(input.email, input.name, input.password));
  });
  app.post('/auth/password/code', async (c) => {
    if (!loginLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(
      c,
      z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, 'The code has six digits'),
        back: z.string().max(500).optional(),
        setup: code.optional(),
      }),
    );
    const done = await p.login.finishWithCode(
      getCookie(c, tryName) ?? '',
      input.code,
      c.req.header('user-agent') ?? '',
      input.setup,
    );
    deleteCookie(c, tryName, cookie);
    setCookie(c, cookieName, done.token, { ...cookie, maxAge: done.hours * 3600 });
    return c.json({ to: input.setup ? '/welcome' : safePath(input.back) });
  });

  const leave = async (c: C, options: { strong?: boolean; code?: string; back?: string }) => {
    const { to, trip } = await p.login.start(options);
    setCookie(c, tripName, trip, { ...cookie, maxAge: 600 });
    return to;
  };
  app.get('/auth/start', async (c) => {
    if (!loginLimit(caller(c))) return c.text('Too many tries. Wait a minute.', 429);
    if (await p.passwords.isOn())
      return c.redirect(`/sign-in?back=${encodeURIComponent(safePath(c.req.query('back')))}`);
    return c.redirect(await leave(c, { strong: c.req.query('strong') === '1', back: c.req.query('back') }));
  });
  // The code goes in the body, so that it never ends up in an address or a log.
  app.post('/auth/setup', async (c) => {
    if (!setupLimit(caller(c))) return c.json({ error: 'Too many tries. Wait a minute.' }, 429);
    const input = await read(c, z.object({ code }));
    return c.json({ to: await leave(c, { code: input.code, back: '/welcome' }) });
  });
  app.get('/auth/callback', async (c) => {
    if (!loginLimit(caller(c))) return c.text('Too many tries. Wait a minute.', 429);
    const trip = getCookie(c, tripName);
    deleteCookie(c, tripName, cookie);
    try {
      if (!trip) throw new LoginError('Signing in took too long. Try again.');
      const done = await p.login.finish(new URL(c.req.url).search, trip, c.req.header('user-agent') ?? '');
      setCookie(c, cookieName, done.token, { ...cookie, maxAge: done.hours * 3600 });
      return c.redirect(done.back);
    } catch (error) {
      const known = error instanceof LoginError || (error as { code?: string }).code === 'EG403';
      if (!known)
        p.log.warn({
          request: c.get('requestId'),
          problem: 'sign-in failed',
          name: (error as Error).name,
          code: (error as { code?: string }).code,
        });
      const text = known ? (error as Error).message : 'The company login did not finish. Try again.';
      return c.redirect(`/sign-in?problem=${encodeURIComponent(text)}`);
    }
  });

  ///////////////////////////////////////////////////////////////////////////// everything below needs a person

  const personLimit = rateLimit(600, 60_000);
  app.use('/api/*', async (c, next) => {
    const who = await p.login.who(getCookie(c, cookieName));
    if (!who) return c.json({ error: 'Sign in first' }, 401);
    if (!personLimit(who.principalId)) return c.json({ error: 'Too many requests. Wait a minute.' }, 429);
    c.set('who', who);
    c.header('cache-control', 'no-store');
    return next();
  });
  /** The admin part needs a fresh sign-in, with the second factor of the company login. */
  const strong = async (c: C, next: () => Promise<void>) => {
    if (!(await as(c, access.isStrong)))
      return c.json({ error: 'Sign in again for the admin part', strong: true }, 403);
    await next();
  };

  app.get('/api/me', async (c) =>
    c.json(
      await as(c, async (tx) => ({
        ...(await access.me(tx)),
        // The first steps, for the welcome page of the super admin.
        steps: await tx.one(
          `select (select count(*) > 1 from barrier.admins()) as admin, count(*) > 0 as region,
             count(*) > 0 and count(*) = count(owner_accepted_at) as owner from cortex.region`,
        ),
        strong: await access.isStrong(tx),
        to_decide: await access.countToDecide(tx),
        unread: await recall.countUnread(tx),
        test_sign_in: await tx.value(
          `select coalesce(value ->> 'kind' = 'password', false) from brainstem.setting where key = 'login'`,
        ),
      })),
    ),
  );
  app.patch('/api/me/preferences', async (c) => {
    const input = await read(
      c,
      z.object({
        look: z.enum(['light', 'dark', 'system']).optional(),
        language: z.string().max(10).optional(),
        motion: z.boolean().optional(),
        welcomed: z.boolean().optional(),
      }),
    );
    await as(c, (tx) => access.savePreferences(tx, input));
    return c.json({ ok: true });
  });
  app.get('/api/me/access', async (c) => c.json(await as(c, access.myAccess)));
  app.get('/api/me/sessions', async (c) => c.json(await as(c, access.sessions)));
  app.delete('/api/me/sessions/:id', async (c) => {
    await as(c, (tx) => access.endSession(tx, param(c)));
    return c.json({ ok: true });
  });
  app.post('/api/sign-out', async (c) => {
    await as(c, (tx) => access.endSession(tx, c.get('who').sessionId));
    deleteCookie(c, cookieName, cookie);
    return c.json({ ok: true });
  });
  app.get('/api/notifications', async (c) => c.json(await as(c, recall.notifications)));
  app.post('/api/notifications/read', async (c) => {
    await as(c, recall.markRead);
    return c.json({ ok: true });
  });

  // Explore, schemas and slots
  app.get('/api/explore', async (c) =>
    c.json(
      await as(c, async (tx) => ({ regions: await cortex.regions(tx), schemas: await cortex.schemas(tx) })),
    ),
  );
  app.get('/api/schemas/:id', async (c) => {
    const found = await as(c, async (tx) => {
      const s = await cortex.schema(tx, param(c));
      if (s) await access.recordRead(tx, 'schema', s.id);
      return s;
    });
    return found ? c.json(found) : missing(c);
  });
  app.post('/api/schemas', async (c) => {
    const input = await read(
      c,
      z.object({
        region: id,
        name: z.string().trim().min(1).max(160),
        useWhen: z.string().trim().max(500).default(''),
        appliesTo: z.string().trim().max(200).nullish(),
      }),
    );
    return c.json({ id: await as(c, (tx) => cortex.createSchema(tx, input)) }, 201);
  });
  app.post('/api/schemas/:id/slots', async (c) => {
    const input = await read(c, z.object({ type: z.enum(cortex.slotTypes), name }));
    return c.json({ id: await as(c, (tx) => cortex.createSlot(tx, param(c), input.type, input.name)) }, 201);
  });
  const text = z.string().max(200_000);
  app.put('/api/slots/:id', async (c) => {
    const input = await read(c, z.object({ baseVersion: z.int().min(1), text }));
    return c.json({
      version: await as(c, (tx) => cortex.saveSlot(tx, param(c), input.baseVersion, input.text)),
    });
  });
  app.get('/api/slots/:id/history', async (c) =>
    c.json(
      await as(c, async (tx) => {
        const rows = await cortex.slotHistory(tx, param(c));
        if (rows.length) await access.recordRead(tx, 'slot_trace', param(c));
        return rows;
      }),
    ),
  );
  app.post('/api/slots/:id/release', async (c) => {
    await as(c, (tx) => cortex.releaseSlot(tx, param(c)));
    return c.json({ ok: true });
  });
  app.post('/api/slots/:id/suggestions', async (c) => {
    const input = await read(c, z.object({ text }));
    return c.json({ id: await as(c, (tx) => cortex.suggest(tx, param(c), input.text)) }, 201);
  });
  app.post('/api/suggestions/:id', async (c) => {
    const input = await read(c, z.object({ accept: z.boolean() }));
    await as(c, (tx) => cortex.decideSuggestion(tx, param(c), input.accept));
    return c.json({ ok: true });
  });

  // Regions and access. The owner of a region works without the admin part.
  app.post('/api/regions', async (c) => {
    const input = await read(
      c,
      z.object({ name, parent: id.nullish(), sensitive: z.boolean().default(false) }),
    );
    return c.json(
      { id: await as(c, (tx) => cortex.createRegion(tx, input.name, input.parent ?? null, input.sensitive)) },
      201,
    );
  });
  app.patch('/api/regions/:id', async (c) => {
    const input = await read(c, z.object({ name }));
    await as(c, (tx) => cortex.renameRegion(tx, param(c), input.name));
    return c.json({ ok: true });
  });
  app.post('/api/regions/:id/owner', async (c) => {
    const input = await read(c, z.object({ owner: id, deputy: id.nullish(), why }));
    return c.json({
      result: await as(c, (tx) =>
        cortex.proposeOwner(tx, param(c), input.owner, input.deputy ?? null, input.why),
      ),
    });
  });
  app.get('/api/regions/:id/access', async (c) =>
    c.json(await as(c, (tx) => access.regionAccess(tx, param(c)))),
  );
  app.post('/api/regions/:id/access', async (c) => {
    const input = await read(
      c,
      z.object({
        person: id.nullish(),
        group: id.nullish(),
        permission: z.enum(['read', 'edit', 'approve', 'manage']),
        until: z.iso.datetime({ offset: true }).nullish(),
        why,
      }),
    );
    return c.json({ result: await as(c, (tx) => access.giveAccess(tx, { ...input, region: param(c) })) });
  });
  app.delete('/api/access/:id', async (c) => {
    await as(c, (tx) => access.endAccess(tx, param(c)));
    return c.json({ ok: true });
  });
  app.post('/api/requests', async (c) => {
    const input = await read(c, z.object({ words: z.string().trim().min(3).max(1000) }));
    await as(c, (tx) => access.requestAccess(tx, input.words));
    return c.json({ ok: true }, 201);
  });
  app.get('/api/region-requests', async (c) => c.json(await as(c, access.regionRequests)));
  app.get('/api/approvals', async (c) => {
    const list = await as(c, access.approvals);
    // Who approves sees what changes, but not the reference to a key.
    return c.json(
      list.map((a) =>
        a.payload?.value?.secretRef
          ? { ...a, payload: { ...a.payload, value: { ...a.payload.value, secretRef: undefined } } }
          : a,
      ),
    );
  });
  app.post('/api/approvals/:id', async (c) => {
    const input = await read(c, z.object({ approve: z.boolean() }));
    await as(c, (tx) => access.decide(tx, param(c), input.approve));
    return c.json({ ok: true });
  });
  app.post('/api/approvals/:id/pass-on', async (c) => {
    const input = await read(c, z.object({ region: id }));
    await as(c, (tx) => access.passOn(tx, param(c), input.region));
    return c.json({ ok: true });
  });
  app.get('/api/people', async (c) => {
    const q = z
      .object({ search: z.string().max(100).default(''), after: id.optional() })
      .parse(c.req.query());
    return c.json(await as(c, (tx) => access.people(tx, q.search, q.after ?? null)));
  });
  app.get('/api/people/likely', async (c) => {
    const q = z
      .object({ search: z.string().max(100).default(''), except: z.string().max(4000).default('') })
      .parse(c.req.query());
    const except = z.array(id).parse(q.except.split(',').filter(Boolean));
    return c.json(await as(c, (tx) => access.likelyPeople(tx, q.search, except)));
  });
  app.get('/api/groups', async (c) => c.json(await as(c, access.groups)));
  app.get('/api/admins', async (c) => c.json(await as(c, access.admins)));

  // The ontology
  app.get('/api/types', async (c) => c.json(await as(c, hippocampus.types)));
  app.post('/api/types', async (c) => {
    const input = await read(c, z.object({ name, definition: z.string().trim().min(3).max(500), owner: id }));
    return c.json(
      { id: await as(c, (tx) => hippocampus.proposeType(tx, input.name, input.definition, input.owner)) },
      201,
    );
  });
  app.post('/api/types/:id/approve', async (c) => {
    await as(c, (tx) => hippocampus.approveType(tx, param(c)));
    return c.json({ ok: true });
  });
  const attribute = z.object({
    name,
    definition: z.string().trim().min(3).max(500),
    kind: z.enum(['record', 'practice', 'policy']),
    keep_level: z.enum(['full', 'state', 'pointer']),
    is_sensitive: z.boolean(),
  });
  app.post('/api/attributes', async (c) => {
    const input = await read(
      c,
      attribute
        .extend({
          entity_type_id: id,
          value_type: z.enum(['text', 'number', 'amount', 'date', 'yes_no', 'entity']),
          target_type_id: id.nullish(),
          inverse_name: name.nullish(),
          single_value: z.boolean().default(true),
          region_id: id.nullish(),
        })
        .refine(
          (a) => (a.value_type === 'entity') === !!a.target_type_id,
          'Choose the type on the other side',
        ),
    );
    return c.json({ id: await as(c, (tx) => hippocampus.saveAttribute(tx, null, input)) }, 201);
  });
  app.patch('/api/attributes/:id', async (c) => {
    const input = await read(c, attribute.partial());
    await as(c, (tx) => hippocampus.saveAttribute(tx, param(c), input));
    return c.json({ ok: true });
  });
  // What Mineness learned
  app.get('/api/memories', async (c) => {
    const q = z
      .object({ search: z.string().max(200).default(''), entity: id.optional() })
      .parse(c.req.query());
    return c.json(await as(c, (tx) => recall.search(tx, q.search, q.entity ?? null)));
  });
  app.get('/api/memories/:id', async (c) => {
    const found = await as(c, async (tx) => {
      const m = await recall.memory(tx, param(c));
      if (m) await access.recordRead(tx, 'memory', m.id);
      return m;
    });
    return found ? c.json(found) : missing(c);
  });
  app.post('/api/memories/:id/move', async (c) => {
    const input = await read(c, z.object({ to: z.string().trim().min(1).max(160) }));
    return c.json({ id: await as(c, (tx) => hippocampus.moveMemory(tx, param(c), input.to)) });
  });
  app.get('/api/entities/:id', async (c) => {
    const found = await as(c, (tx) => recall.entity(tx, param(c)));
    return found ? c.json(found) : missing(c);
  });
  app.post('/api/entities/:id/merge', async (c) => {
    const input = await read(c, z.object({ into: id }));
    await as(c, (tx) => hippocampus.merge(tx, param(c), input.into));
    return c.json({ ok: true });
  });
  app.post('/api/entities/:id/split', async (c) => {
    await as(c, (tx) => hippocampus.split(tx, param(c)));
    return c.json({ ok: true });
  });
  app.get('/api/dashboard', async (c) =>
    c.json(await as(c, (tx) => recall.dashboard(tx, id.nullable().parse(c.req.query('region') || null)))),
  );

  // The admin part
  const admin = new Hono<Env>();
  admin.use(strong);
  admin.post('/people', async (c) => {
    const input = await read(c, z.object({ email: z.email().trim(), name }));
    return c.json({ id: await as(c, (tx) => access.invite(tx, input.email, input.name)) }, 201);
  });
  admin.post('/admins', async (c) => {
    const input = await read(c, z.object({ person: id, kinds: z.array(z.string()).min(1), why }));
    return c.json({
      result: await as(c, (tx) => access.makeAdmin(tx, input.person, input.kinds, input.why)),
    });
  });
  admin.delete('/admins/:id/:kind', async (c) => {
    await as(c, (tx) => access.endAdmin(tx, param(c), c.req.param('kind')));
    return c.json({ ok: true });
  });
  /** What an admin needs before connecting an app. */
  admin.get('/apps/:system', (c) => {
    const app = p.thalamus.connector(c.req.param('system'));
    if (!app) return missing(c);
    return c.json({
      name: app.name,
      events: `${p.url}/hooks/${app.system}`,
      manifest: app.manifest?.(p.url),
    });
  });
  admin.get('/connections', async (c) => c.json(await as(c, connections.list)));
  admin.get('/connections/:id', async (c) =>
    c.json(
      await as(c, async (tx) => ({
        spaces: await connections.spaces(tx, param(c)),
        bindings: await connections.bindings(tx, param(c)),
      })),
    ),
  );
  admin.post('/connections', async (c) => {
    const input = await read(
      c,
      z.object({
        system: z.string().regex(/^[a-z0-9-]{2,40}$/),
        name,
        mode: z.enum(['push', 'pull']),
        secret: z.string().min(1).max(20_000),
        why,
      }),
    );
    const app = p.thalamus.connector(input.system);
    if (!app) return c.json({ error: 'Mineness has no connector for this app yet' }, 400);
    let secret: unknown;
    try {
      secret = JSON.parse(input.secret);
    } catch {}
    // Also checks the form of the keys, so that a mistake shows now and not after the approval.
    app.secret.parse(secret);
    const secretRef = await p.keys.put(input.secret);
    try {
      const made = await as(c, async (tx) => {
        const id = await connections.add(tx, { ...input, secretRef });
        const status = await tx.value('select status from senses.connection where id = $1', [id]);
        return { id, result: status === 'active' ? 'done' : 'waiting' };
      });
      return c.json(made, 201);
    } catch (error) {
      await p.keys.remove(secretRef);
      throw error;
    }
  });
  admin.post('/connections/:id/retry', async (c) =>
    c.json({ again: await as(c, (tx) => connections.retry(tx, param(c))) }),
  );
  const aiSettings = (tx: Tx) =>
    tx
      .rows(`select key, value from brainstem.setting where key like 'ai.%'`)
      .then((rows) => Object.fromEntries(rows.map((r) => [r.key, r.value])));
  const change = (c: C, key: string, value: unknown, why: string | undefined) =>
    as(c, (tx) => tx.value('select brainstem.change_setting($1, $2, $3)', [key, JSON.stringify(value), why]));
  const systemAdmin = (c: C) => as(c, (tx) => tx.value(`select barrier.is_admin('system_admin')`));
  admin.post('/ai/providers/:provider', async (c) => {
    const provider = z.enum(providers).parse(c.req.param('provider'));
    const input = await read(
      c,
      z.object({
        key: z.string().trim().max(500).optional(),
        url: z
          .url({ protocol: /^https?$/ })
          .max(300)
          .optional(),
        why,
      }),
    );
    if (needsAddress(provider) ? !input.url : !input.key || input.url)
      return c.json({ error: needsAddress(provider) ? 'Fill in the address' : 'Fill in the key' }, 400);
    // Over the internet, text only travels encrypted. A server of the company may be on its own network.
    if (provider === 'other' && !input.url?.startsWith('https://'))
      return c.json({ error: 'The address must start with https://' }, 400);
    const old = (await as(c, aiSettings))[`ai.provider.${provider}`]?.secretRef;
    const secretRef = input.key ? await p.keys.put(input.key) : undefined;
    try {
      const value = { secretRef, url: input.url?.replace(/\/+$/, '') };
      const result = await change(c, `ai.provider.${provider}`, value, input.why);
      if (old && result === 'done') await p.keys.remove(old);
      return c.json({ result });
    } catch (error) {
      if (secretRef) await p.keys.remove(secretRef);
      throw error;
    }
  });
  /** What an admin may see of a connected provider: enough of the key to recognise it, and never the whole. */
  admin.get('/ai/providers/:provider', async (c) => {
    const provider = z.enum(providers).parse(c.req.param('provider'));
    if (!(await systemAdmin(c))) return c.json({ error: 'You may not do this' }, 403);
    const setting = `ai.provider.${provider}`;
    const now = (await as(c, aiSettings))[setting];
    if (!now) return c.json({ connected: false });
    const key = now.secretRef ? await p.keys.get(now.secretRef).catch(() => '') : '';
    const story = await as(c, (tx) => tx.one('select * from brainstem.setting_story($1)', [setting]));
    return c.json({
      connected: true,
      url: now.url,
      key: key.length >= 20 ? `${key.slice(0, 6)}…${key.slice(-4)}` : key && '…',
      ...story,
    });
  });
  admin.delete('/ai/providers/:provider', async (c) => {
    const provider = z.enum(providers).parse(c.req.param('provider'));
    const setting = `ai.provider.${provider}`;
    const old = (await as(c, aiSettings))[setting]?.secretRef;
    const result = await change(c, setting, null, undefined);
    if (old) await p.keys.remove(old);
    return c.json({ result });
  });
  admin.post('/ai/work/:work', async (c) => {
    const work = z.enum(works).parse(c.req.param('work'));
    const { why: reason, ...value } = await read(c, WorkSettings.extend({ why }));
    if (!(await systemAdmin(c))) return c.json({ error: 'You may not do this' }, 403);
    if (!knowsPrice(value))
      return c.json({ error: 'Fill in the price of this model, so that the monthly limit works' }, 400);
    const access = await accessTo(value.provider, await as(c, aiSettings), (ref) => p.keys.get(ref));
    if (!access) return c.json({ error: 'Connect this provider first' }, 400);
    // Shows a wrong name or a model that cannot do this now, and not when messages get stuck.
    let fits = false;
    try {
      fits = await tryModel(value, access, p.fetcher);
    } catch (error) {
      const { status, reason } = error as { status?: number; reason?: string };
      const refused = `The provider refused this model (${status})${reason ? `. It says: ${reason}` : ''}`;
      return c.json({ error: status ? refused : 'The provider cannot be reached' }, 400);
    }
    if (!fits) return c.json({ error: 'This model does not answer in the form that Mineness needs' }, 400);
    return c.json({ result: await change(c, `ai.work.${work}`, value, reason) });
  });
  admin.post('/connections/:id/status', async (c) => {
    const input = await read(c, z.object({ status: z.enum(['active', 'paused']) }));
    await as(c, (tx) => connections.setStatus(tx, param(c), input.status));
    return c.json({ ok: true });
  });
  admin.post('/connections/:id/bindings', async (c) => {
    const input = await read(
      c,
      z.object({
        part: z.enum(['connection', 'space', 'route', 'record_type', 'field']),
        selector: z.string().trim().max(300).default(''),
        region: id,
        why,
      }),
    );
    return c.json({ result: await as(c, (tx) => connections.bind(tx, { ...input, connection: param(c) })) });
  });
  admin.delete('/bindings/:id', async (c) => {
    await as(c, (tx) => connections.unbind(tx, param(c)));
    return c.json({ ok: true });
  });
  admin.get('/settings', async (c) =>
    c.json(
      await as(c, async (tx) => {
        if (!(await tx.value(`select barrier.is_admin('system_admin')`))) return [];
        const rows = await tx.rows(
          'select key, value, needs_second, changed_at from brainstem.setting order by key',
        );
        // The reference to a key is of no use to anybody here.
        return rows.map((r) =>
          r.value?.secretRef ? { ...r, value: { ...r.value, secretRef: undefined } } : r,
        );
      }),
    ),
  );
  admin.put('/settings/:key', async (c) => {
    const input = await read(c, z.object({ value: z.json(), why }));
    const key = c.req.param('key');
    if (['login', 'directory', 'mail'].includes(key) || /^ai\.(provider|work)\./.test(key))
      return c.json({ error: 'This setting cannot be changed here' }, 400);
    return c.json({
      result: await as(c, (tx) =>
        tx.value('select brainstem.change_setting($1, $2, $3)', [
          key,
          JSON.stringify(input.value),
          input.why,
        ]),
      ),
    });
  });
  admin.post('/pause', async (c) => {
    const input = await read(c, z.object({ stop: z.boolean(), why }));
    await as(c, (tx) => tx.rows('select brainstem.pause($1, $2)', [input.stop, input.why]));
    return c.json({ ok: true });
  });
  admin.get('/audit', async (c) =>
    c.json(
      await as(c, (tx) =>
        access.audit(
          tx,
          id.nullable().parse(c.req.query('before') || null),
          id.nullable().parse(c.req.query('person') || null),
        ),
      ),
    ),
  );
  admin.post('/audit/people', async (c) => {
    const input = await read(c, z.object({ person: id, why: z.string().trim().max(500) }));
    return c.json({ id: await as(c, (tx) => access.askLookUp(tx, input.person, input.why)) }, 201);
  });
  admin.get('/audit/check', async (c) => c.json(await as(c, access.auditProblems)));
  app.route('/api/admin', admin);
  app.all('/api/*', (c) => c.json({ error: 'This does not exist' }, 404));
  return app;
}

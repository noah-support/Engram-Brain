import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { Database, KeyStore, Who } from '@mineness/brainstem';
import { EncryptJWT, jwtDecrypt } from 'jose';
import * as oidc from 'openid-client';
import { z } from 'zod';

export const LoginSettings = z.object({
  issuer: z.url(),
  clientId: z.string().min(1).max(500),
  secretRef: z.string(),
  /** Only people with an address in one of these domains can sign in. */
  domains: z
    .array(
      z
        .string()
        .toLowerCase()
        .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
    )
    .min(1),
  /** Refuse an admin sign-in when the company login does not confirm a second factor. */
  requireSecondFactor: z.boolean().default(false),
});
export type LoginSettings = z.infer<typeof LoginSettings>;

/** What we must remember between leaving for the company login and coming back. */
interface Trip {
  state: string;
  nonce: string;
  verifier: string;
  strong: boolean;
  /** The one-time code of the installation, during setup. */
  code?: string;
  back: string;
}

export const hash = (value: string) => createHash('sha256').update(value).digest();
/** Belongs to one try to sign in, so the same code is of no use in another. */
export const hashCode = (tried: Buffer, code: string) => hash(`${tried.toString('hex')}|${code}`);
export const newToken = () => randomBytes(32).toString('base64url');

export class LoginError extends Error {}

/** Only a path on this server, so that nobody can send people elsewhere after signing in. */
export const safePath = (path?: string) => (path && /^\/(?![/\\])[^\s\\]*$/.test(path) ? path : '/');

const twoFactors = ['mfa', 'hwk', 'otp', 'fpt', 'face', 'swk', 'sms'];
const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

/** Asks the company login for its addresses. Also used to test new settings before saving them. */
export async function discover(
  issuer: string,
  clientId: string,
  secret: string,
): Promise<oidc.Configuration> {
  const url = new URL(issuer);
  if (url.protocol !== 'https:' && !isLocal(url)) throw new LoginError('The address must start with https');
  return oidc.discovery(url, clientId, secret, undefined, {
    execute: isLocal(url) ? [oidc.allowInsecureRequests] : [],
    timeout: 10,
  });
}

export class Login {
  readonly #db: Database;
  readonly #keys: KeyStore;
  readonly #url: string;
  readonly #cookieKey: Uint8Array;
  #known: { id: string; config: oidc.Configuration; at: number } | undefined;

  constructor(options: { db: Database; keys: KeyStore; url: string; masterKey: string }) {
    this.#db = options.db;
    this.#keys = options.keys;
    this.#url = options.url;
    this.#cookieKey = new Uint8Array(hkdfSync('sha256', options.masterKey, 'engram', 'login trip', 32));
  }

  get returnAddress() {
    return `${this.#url}/auth/callback`;
  }

  async settings(): Promise<LoginSettings | null> {
    const value = await this.#db.as({}, (tx) =>
      tx.value(`select value from brainstem.setting where key = 'login'`),
    );
    return value && value.kind !== 'password' ? LoginSettings.parse(value) : null;
  }

  async #configuration(s: LoginSettings) {
    const id = `${s.issuer}|${s.clientId}|${s.secretRef}`;
    if (this.#known?.id === id && Date.now() - this.#known.at < 3_600_000) return this.#known.config;
    const config = await discover(s.issuer, s.clientId, await this.#keys.get(s.secretRef));
    this.#known = { id, config, at: Date.now() };
    return config;
  }

  async start(options: {
    strong?: boolean;
    code?: string;
    back?: string;
  }): Promise<{ to: string; trip: string }> {
    const s = await this.settings();
    if (!s) throw new LoginError('The company login is not connected yet');
    const config = await this.#configuration(s);
    const back = safePath(options.back);
    const trip: Trip = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      strong: options.strong ?? false,
      code: options.code,
      back,
    };
    const to = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.returnAddress,
      scope: 'openid email profile',
      state: trip.state,
      nonce: trip.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(trip.verifier),
      code_challenge_method: 'S256',
      ...(trip.strong ? { prompt: 'login', max_age: '0' } : {}),
    });
    const sealed = await new EncryptJWT({ ...trip })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setExpirationTime('10m')
      .encrypt(this.#cookieKey);
    return { to: to.href, trip: sealed };
  }

  async finish(
    query: string,
    sealed: string,
    device: string,
  ): Promise<{ token: string; back: string; hours: number }> {
    const trip = await jwtDecrypt<Trip>(sealed, this.#cookieKey).then(
      (r) => r.payload,
      () => {
        throw new LoginError('Signing in took too long. Try again.');
      },
    );
    const s = await this.settings();
    if (!s) throw new LoginError('The company login is not connected yet');
    const config = await this.#configuration(s);
    const tokens = await oidc.authorizationCodeGrant(config, new URL(`${this.returnAddress}${query}`), {
      expectedState: trip.state,
      expectedNonce: trip.nonce,
      pkceCodeVerifier: trip.verifier,
      idTokenExpected: true,
      ...(trip.strong ? { maxAge: 300 } : {}),
    });
    const claims = tokens.claims()!;
    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
    if (!email || claims.email_verified === false)
      throw new LoginError('The company login did not confirm your address');
    if (!s.domains.includes(email.split('@')[1] ?? ''))
      throw new LoginError('This account does not belong to the company');
    const factors = Array.isArray(claims.amr) ? claims.amr : [];
    if (trip.strong && s.requireSecondFactor && !factors.some((f) => twoFactors.includes(String(f))))
      throw new LoginError('The company login did not confirm a second factor');

    const name =
      typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : email.split('@')[0]!;
    // An issuer gives every person an ID that never changes. An address can go to someone else later.
    const done = await this.#open(
      { ref: `${claims.iss}|${claims.sub}`, email, name, how: 'oidc', device },
      { strong: trip.strong, setupCode: trip.code },
    );
    return { ...done, back: trip.back };
  }

  /** The last step with a password: the code that was sent. It proves that the mailbox is theirs. */
  async finishWithCode(
    tryToken: string,
    code: string,
    device: string,
    setupCode?: string,
  ): Promise<{ token: string; hours: number }> {
    const tried = hash(tryToken);
    const found = await this.#db.as({}, (tx) =>
      tx.one('select * from barrier.use_code($1, $2)', [tried, hashCode(tried, code)]),
    );
    if (!found) throw new LoginError('This code is not right, or too old');
    const email: string = found.email;
    // Password and code are two factors, and both are fresh.
    return this.#open(
      { ref: `password|${email}`, email, name: found.name ?? email.split('@')[0]!, how: 'password', device },
      { strong: true, setupCode },
    );
  }

  /** Opens a session for someone who has proved who they are. */
  async #open(
    person: { ref: string; email: string; name: string; how: 'oidc' | 'password'; device: string },
    options: { strong: boolean; setupCode?: string },
  ): Promise<{ token: string; hours: number }> {
    const token = newToken();
    const { hours, sessionId, principalId } = await this.#db.as({}, async (tx) => {
      const hours = await tx.value<number>(`select value from brainstem.setting where key = 'session.hours'`);
      const hasDirectory = await tx.value<boolean>(
        `select value <> 'null' from brainstem.setting where key = 'directory'`,
      );
      const sessionId = await tx.value<string | null>(
        'select barrier.sign_in($1, $2, $3, $4, $5, $6, $7, $8)',
        [
          person.ref,
          person.email,
          person.name,
          hash(token),
          person.how,
          person.device.slice(0, 200),
          hours,
          !hasDirectory || !!options.setupCode,
        ],
      );
      const found = sessionId
        ? await tx.one('select principal_id from barrier.session_of($1)', [hash(token)])
        : undefined;
      return { hours, sessionId, principalId: found?.principal_id as string | undefined };
    });
    if (!sessionId || !principalId)
      throw new LoginError('You do not have an account here yet. Ask your admin.');
    const who: Who = { principalId, sessionId };
    if (options.setupCode)
      await this.#db.as(who, (tx) => tx.rows('select barrier.first_admin($1)', [hash(options.setupCode!)]));
    // The first admin has just proved who they are, with the code of the server on top.
    if (options.strong || options.setupCode)
      await this.#db.as(who, (tx) => tx.rows('select barrier.mark_strong($1, 30)', [sessionId]));
    return { token, hours };
  }

  async who(token: string | undefined): Promise<{ principalId: string; sessionId: string } | null> {
    if (!token) return null;
    const row = await this.#db.as({}, (tx) => tx.one('select * from barrier.session_of($1)', [hash(token)]));
    return row ? { principalId: row.principal_id, sessionId: row.session_id } : null;
  }

  /** The first step of the setup: connect the company login with the one-time code. */
  async connect(
    code: string,
    input: { issuer: string; clientId: string; clientSecret: string; domains: string[] },
  ) {
    const valid = await this.#db.as({}, (tx) =>
      tx.value('select barrier.setup_code_valid($1)', [hash(code)]),
    );
    if (!valid) throw new LoginError('This code is not valid');
    await discover(input.issuer, input.clientId, input.clientSecret).catch((error) => {
      if (error instanceof LoginError) throw error;
      throw new LoginError('This address does not answer like a company login');
    });
    const secretRef = await this.#keys.put(input.clientSecret);
    const settings = LoginSettings.parse({ ...input, secretRef });
    await this.#db.as({}, (tx) =>
      tx.rows('select barrier.setup_login($1, $2)', [hash(code), JSON.stringify(settings)]),
    );
  }
}

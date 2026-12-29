// Signing in with an address, a password and a code by mail. Only meant for testing.
import { createHmac, randomBytes, randomInt, scrypt } from 'node:crypto';
import type { Database, KeyStore } from '@mineness/brainstem';
import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { hash, hashCode, LoginError, newToken } from './login.ts';

const domain = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
/** Everybody can get an address here, so the whole domain can never be allowed. */
const open = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|aol|gmx|proton|protonmail|mail)\./;
export const Allowed = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => z.email().safeParse(v).success || domain.test(v), 'This is not an address or a domain')
      .refine(
        (v) => v.includes('@') || !open.test(v),
        'Everybody can use this domain. Fill in whole addresses',
      ),
  )
  .min(1)
  .max(200);
export const PasswordSettings = z.object({ kind: z.literal('password'), allowed: Allowed });

export const MailSettings = z.object({
  host: z.string().trim().min(1).max(200),
  port: z.coerce.number().int().min(1).max(65_535),
  user: z.string().trim().max(200).default(''),
  from: z.email(),
  secretRef: z.string().optional(),
});
export type MailSettings = z.infer<typeof MailSettings>;
export const NewPassword = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(200, 'Use at most 200 characters');

export type SendMail = (to: string, subject: string, text: string) => Promise<void>;
export function mailer(s: MailSettings, password: string) {
  const here = ['localhost', '127.0.0.1', 'host.docker.internal'].includes(s.host);
  const transport = createTransport({
    host: s.host,
    port: s.port,
    secure: s.port === 465,
    // A code never travels over the internet unencrypted.
    requireTLS: !here && s.port !== 465,
    auth: s.user ? { user: s.user, pass: password } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return {
    check: async () => {
      await transport.verify();
    },
    send: (async (to, subject, text) => {
      await transport.sendMail({ from: s.from, to, subject, text });
    }) as SendMail,
  };
}

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((done, fail) =>
    scrypt(
      password.normalize('NFKC'),
      salt,
      32,
      { N: 2 ** 16, r: 8, p: 2, maxmem: 128 * 1024 * 1024 },
      (error, key) => (error ? fail(error) : done(key)),
    ),
  );
/** What is stored of a new password. */
export async function storePassword(password: string) {
  const salt = randomBytes(16);
  return { salt, hash: await derive(password, salt) };
}
export const newSignInCode = () => String(randomInt(1_000_000)).padStart(6, '0');

export class PasswordLogin {
  readonly #db: Database;
  readonly #keys: KeyStore;
  readonly #masterKey: string;
  readonly #product: string;
  readonly #send: SendMail | undefined;
  readonly #problem: (error: Error) => void;

  constructor(options: {
    db: Database;
    keys: KeyStore;
    masterKey: string;
    product: string;
    /** Only for tests. */
    send?: SendMail;
    /** Called when a mail cannot be sent while the person must not notice. */
    problem?: (error: Error) => void;
  }) {
    this.#db = options.db;
    this.#keys = options.keys;
    this.#masterKey = options.masterKey;
    this.#product = options.product;
    this.#send = options.send;
    this.#problem = options.problem ?? (() => {});
  }

  async #setting(key: string) {
    return this.#db.as({}, (tx) => tx.value('select value from brainstem.setting where key = $1', [key]));
  }
  async isOn(): Promise<boolean> {
    return (await this.#setting('login'))?.kind === 'password';
  }
  async hasMail(): Promise<boolean> {
    return !!this.#send || !!(await this.#setting('mail'));
  }
  async #mail(email: string, code: string) {
    let send = this.#send;
    if (!send) {
      const value = await this.#setting('mail');
      // Without a mail server, the person who runs the server makes a code there.
      if (!value) return;
      const s = MailSettings.parse(value);
      send = mailer(s, s.secretRef ? await this.#keys.get(s.secretRef) : '').send;
    }
    await send(
      email,
      `${this.#product}: your code`,
      `Your code is ${code}. It works for 10 minutes.\n\nDid you not ask for this? Then do not give the code to anyone.`,
    );
  }
  async #must() {
    if (!(await this.isOn())) throw new LoginError('This way of signing in is off');
  }

  /** Step 1 for someone with a password. Gives the token that belongs to this try. */
  async start(email: string, password: string): Promise<string> {
    await this.#must();
    const known: Buffer | null = await this.#db.as({}, (tx) =>
      tx.value('select barrier.password_salt($1)', [email]),
    );
    // An unknown address costs just as much time, and gets the same answer.
    const salt =
      known ?? createHmac('sha256', this.#masterKey).update(`salt|${email}`).digest().subarray(0, 16);
    const given = await derive(password, salt);
    const token = newToken();
    const code = newSignInCode();
    const result = await this.#db.as({}, (tx) =>
      tx.value('select barrier.check_password($1, $2, $3, $4)', [
        email,
        given,
        hash(token),
        hashCode(hash(token), code),
      ]),
    );
    if (result === 'wait') throw new LoginError('Too many tries. Wait a while and try again');
    if (result !== 'code') throw new LoginError('This address and password do not belong together');
    await this.#mail(email, code).catch((error) => {
      this.#problem(error);
      throw new LoginError('The code could not be sent. Ask the person who runs this server');
    });
    return token;
  }

  /** Step 1 for a new account or a forgotten password. Never tells whether the address may sign in. */
  async startNew(email: string, name: string, password: string): Promise<string> {
    await this.#must();
    const { salt, hash: key } = await storePassword(password);
    const token = newToken();
    const code = newSignInCode();
    const send = await this.#db.as({}, (tx) =>
      tx.value('select barrier.ask_password($1, $2, $3, $4, $5, $6)', [
        email,
        name,
        salt,
        key,
        hash(token),
        hashCode(hash(token), code),
      ]),
    );
    // Not awaited: the time it takes would tell that this address is known.
    if (send) this.#mail(email, code).catch(this.#problem);
    return token;
  }

  /** Chooses this way of signing in, during the setup. */
  async connect(setupCode: string, allowed: string[], mail?: MailSettings & { password?: string }) {
    const valid = await this.#db.as({}, (tx) =>
      tx.value('select barrier.setup_code_valid($1)', [hash(setupCode)]),
    );
    if (!valid) throw new LoginError('This code is not valid');
    let saved: MailSettings | null = null;
    if (mail) {
      const { password = '', ...s } = mail;
      await mailer(s, password)
        .check()
        .catch(() => {
          throw new LoginError('The mail server does not accept this. Check the address, name and password');
        });
      saved = { ...s, secretRef: password ? await this.#keys.put(password) : undefined };
    }
    await this.#db.as({}, (tx) =>
      tx.rows('select barrier.setup_password($1, $2, $3)', [
        hash(setupCode),
        JSON.stringify(Allowed.parse(allowed)),
        JSON.stringify(saved),
      ]),
    );
  }
}

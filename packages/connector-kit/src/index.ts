// Everything a connector may use, and everything it must offer. The guide is docs/connectors/BUILDING.md.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';

/** The version of the guide a connector follows. */
export const guideVersion = 1;

export type SourceRank = 'system' | 'document' | 'meeting' | 'message' | 'unverified';
export type Lane = 'fast' | 'batch';

/** One message, document or record, exactly as the app has it. A connector never judges what is true. */
export interface Item {
  recordType: string;
  /** Recognises the item in the app, together with the connection. Never changes. */
  externalRef: string;
  /** Later versions must sort after earlier ones, as text. */
  version: string;
  /** The channel, folder or other part that an admin links to a region. */
  space: string;
  /** Set when the app says so with the item. Mineness then checks who the members are before it reads. */
  isPrivate?: boolean;
  /** What belongs together, such as a thread. The AI reads it as one conversation. */
  contextRef?: string;
  /** The ID of the author in the app. */
  author: string;
  changedBy: 'person' | 'agent' | 'app';
  text: string;
  occurredAt: Date;
  /** The part of the link after the address of the company in the app. */
  path: string;
}
export type Change =
  | { type: 'item'; item: Item }
  | { type: 'removed'; externalRef: string }
  /** Something without knowledge. Only the count is kept. */
  | { type: 'noise'; reason: string }
  /** The app could not deliver everything since this moment. */
  | { type: 'missed'; since: Date }
  /** Members or visibility changed, so access must be compared again. */
  | { type: 'access' };

export interface Request {
  headers: { get(name: string): string | null };
  body: string;
  now: Date;
}
export interface Received {
  changes: Change[];
  /** What the app wants to hear back. */
  reply?: string;
}
export interface Space {
  ref: string;
  name: string;
  isPrivate: boolean;
}
export interface Person {
  ref: string;
  name: string;
  email?: string;
  isBot: boolean;
}

export interface Connector<Secret = any> {
  /** Lower-case letters. Also the name of the folder. */
  system: string;
  name: string;
  guideVersion: number;
  secret: z.ZodType<Secret>;
  recordTypes: Record<string, { rank: SourceRank; lane: Lane }>;
  /** What an admin pastes in the app to give Mineness its rights, when the app supports that. */
  manifest?(url: string): string;
  /** A greeting the app sends before it is connected. Holds no data, so it needs no signature. */
  greeting?(request: Request): string | undefined;
  /** Checks the signature and the age first, and throws Refused when they are wrong. */
  receive(request: Request, secret: Secret): Received;
  /** The app, ready to be called with the key of this connection. */
  open(secret: Secret, fetcher: typeof fetch): OpenApp;
}
export interface OpenApp {
  /** Checks the key. Gives the address of the company in the app, such as https://example.slack.com */
  check(): Promise<{ address: string }>;
  people(): AsyncIterable<Person[]>;
  spaces(): AsyncIterable<Space[]>;
  members(space: string): Promise<string[]>;
  /** Everything since this moment, one page at a time. The place is what the last page gave back. */
  history(space: string, since: Date, place?: string): Promise<{ changes: Change[]; next?: string }>;
}

/** The request does not come from the app, or is too old. */
export class Refused extends Error {}
/** The app asks us to slow down. */
export class Wait extends Error {
  readonly seconds: number;
  constructor(seconds: number) {
    super('The app asks to wait');
    this.seconds = seconds;
  }
}
/** The key no longer works, or a right is missing. Trying again does not help. */
export class NoAccess extends Error {}

const oldest = 5 * 60;
/** Throws when a signature is wrong or older than five minutes. Compares in constant time. */
export function checkSignature(options: {
  key: string;
  signed: string;
  signature: string | null;
  timestamp: string | null;
  now: Date;
}) {
  const at = Number(options.timestamp);
  if (!options.signature || !options.timestamp || !Number.isFinite(at)) throw new Refused('No signature');
  if (Math.abs(options.now.getTime() / 1000 - at) > oldest) throw new Refused('Too old');
  const expected = createHmac('sha256', options.key).update(options.signed).digest();
  const given = Buffer.from(options.signature.replace(/^[a-z0-9]+=/, ''), 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new Refused('Wrong signature');
}

/** Calls the app without going over its limit. Reading only: there is no way to send a change. */
export function reader(options: {
  base: string;
  headers: Record<string, string>;
  perMinute: number;
  fetcher: typeof fetch;
}) {
  // Short bursts are fine for an app, as long as the average stays below its limit.
  const step = 60_000 / options.perMinute;
  const burst = (options.perMinute / 4) * step;
  let next = 0;
  return async (path: string, query: Record<string, string | number | undefined> = {}): Promise<any> => {
    next = Math.max(next, Date.now() - burst) + step;
    const wait = next - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    const url = new URL(path, options.base);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const response = await options.fetcher(url, {
      headers: options.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 429) throw new Wait(Number(response.headers.get('retry-after')) || 60);
    if (response.status === 401 || response.status === 403) throw new NoAccess(`Status ${response.status}`);
    if (!response.ok) throw new Error(`The app answered with status ${response.status}`);
    return response.json();
  };
}

/** Nothing but emoji, punctuation or a link to nothing. */
export const hasWords = (text: string) => /\p{L}{2,}|\d/u.test(text.replace(/:[a-z0-9_+-]+:/g, ' '));

/** What each connector offers to the standard tests. */
export interface Examples {
  secret: string;
  /** A request as the app would send it, with a good signature. */
  request(
    what: 'message' | 'edited' | 'removed' | 'reply' | 'by a bot' | 'noise',
    options: { now: Date; text?: string },
  ): { headers: Record<string, string>; body: string };
  /** Answers like the app, with invented data: at least one open and one private space, and two pages of history. */
  app: typeof fetch;
  openSpace: string;
  privateSpace: string;
}

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Keeps the keys of connected apps, encrypted and outside the database. The database only holds a reference. */
export interface KeyStore {
  put(value: string): Promise<string>;
  get(ref: string): Promise<string>;
  remove(ref: string): Promise<void>;
}

export class FileKeyStore implements KeyStore {
  readonly #folder: string;
  readonly #key: Buffer;
  constructor(folder: string, masterKey: string) {
    if (masterKey.length < 32) throw new Error('The master key is too short');
    this.#folder = folder;
    this.#key = Buffer.from(hkdfSync('sha256', masterKey, 'engram', 'key store', 32));
  }
  #path(ref: string) {
    if (!/^[0-9a-f-]{36}$/.test(ref)) throw new Error('Unknown key');
    return join(this.#folder, ref);
  }
  async put(value: string) {
    const ref = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(ref));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    const path = this.#path(ref);
    // The group of the folder is the backup, which has to copy these files. It cannot decrypt them.
    await writeFile(`${path}.new`, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o640 });
    await rename(`${path}.new`, path);
    return ref;
  }
  async get(ref: string) {
    const raw = await readFile(this.#path(ref));
    const plain = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12))
      .setAAD(Buffer.from(ref))
      .setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([plain.update(raw.subarray(28)), plain.final()]).toString('utf8');
  }
  async remove(ref: string) {
    await rm(this.#path(ref), { force: true });
  }
}

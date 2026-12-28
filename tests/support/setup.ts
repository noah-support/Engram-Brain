import pg from 'pg';
import { migrate, setPasswords } from '../../packages/brainstem/src/migrate.ts';
import { ownerUrl, passwords, template } from './db.ts';

/** Builds one database with all migrations. Every test file then works on its own copy. */
export default async function setup() {
  const admin = new pg.Client({ connectionString: ownerUrl('postgres') });
  await admin.connect();
  const old = await admin.query(`select datname from pg_database where datname like 'engram_test%'`);
  for (const { datname } of old.rows) await admin.query(`drop database if exists ${datname} with (force)`);
  await admin.query(`create database ${template}`);
  await migrate(ownerUrl(template));
  await setPasswords(ownerUrl(template), passwords);
  await admin.end();
}

import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ReservedSql } from 'postgres';

const LOCK = 71940312;
const LOCK_PAUSE_MS = 2000;
const LOCK_ATTEMPTS = 100;

export interface Migration {
  name: string;
  sql: string;
}

const isLockTimeout = (error: unknown) => (error as { code?: string }).code === '55P03';

async function record(db: ReservedSql, name: string, hash: string) {
  await db`insert into flare_migrations (name, hash) values (${name}, ${hash})`;
}

async function applyOnce(db: ReservedSql, { name, sql }: Migration, hash: string) {
  await db`begin`;
  try {
    await db`set local lock_timeout = '1s'`;
    await db.unsafe(sql);
    await record(db, name, hash);
    await db`commit`;
  } catch (error) {
    await db`rollback`;
    throw error;
  }
}

async function applyFile(db: ReservedSql, migration: Migration, hash: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await applyOnce(db, migration, hash);
    } catch (error) {
      if (!isLockTimeout(error) || attempt === LOCK_ATTEMPTS) throw error;
      await sleep(LOCK_PAUSE_MS);
    }
  }
}

async function buildIndexes(db: ReservedSql, { name, sql }: Migration, hash: string) {
  for (const statement of sql.split(';').map((part) => part.trim())) {
    if (!statement) continue;
    const [, create, index, rest] =
      /^(CREATE (?:UNIQUE )?INDEX) (\w+)( .+)$/s.exec(statement) ?? [];
    if (!index) throw new Error(`Only CREATE INDEX is allowed in ${name}`);
    const [unfinished] =
      await db`select 1 from pg_index where indexrelid = to_regclass(${index}) and not indisvalid`;
    if (unfinished) await db.unsafe(`DROP INDEX CONCURRENTLY ${index}`);
    await db.unsafe(`${create} CONCURRENTLY IF NOT EXISTS ${index}${rest}`);
  }
  await record(db, name, hash);
}

export async function applyMigrations(db: ReservedSql, files: Migration[]) {
  while (!(await db`select pg_try_advisory_lock(${LOCK}) as locked`)[0]?.locked) await sleep(500);
  await db`create table if not exists flare_migrations (name text primary key, hash text not null, applied_at timestamptz not null default now())`;
  const applied: string[] = [];
  for (const file of files) {
    const hash = createHash('sha256').update(file.sql).digest('hex');
    const [previous] = await db`select hash from flare_migrations where name = ${file.name}`;
    if (previous && previous.hash !== hash)
      throw new Error(`Previously applied migration changed: ${file.name}`);
    if (previous) continue;
    if (file.name.endsWith('.concurrent.sql')) await buildIndexes(db, file, hash);
    else await applyFile(db, file, hash);
    console.log(`Applied ${file.name}`);
    applied.push(file.name);
  }
  return applied;
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { flareServer, get, kill, sql, start } from './stack.mjs';

const released = '0019_contact_lists.sql';
const database = 'flare_upgrade';
const migrations = new URL('../../migrations/', import.meta.url);
const read = (name) => readFileSync(new URL(name, migrations), 'utf8');
const hash = (text) => createHash('sha256').update(text).digest('hex');
const here = (statement) => sql(statement, database);

function rows(tables) {
  const parts = tables.map(
    (table) => `select '${table}' as name, to_jsonb(t) as row from "${table}" t`,
  );
  const found = JSON.parse(
    here(`select coalesce(json_agg(a), '[]') from (${parts.join(' union all ')}) a`),
  );
  return Object.fromEntries(
    tables.map((table) => [
      table,
      found.filter(({ name }) => name === table).map(({ row }) => row),
    ]),
  );
}

function kept(before, after, changed) {
  for (const [table, old] of Object.entries(before)) {
    const names = Object.keys(old[0] ?? {}).filter((name) => !changed[table]?.includes(name));
    const plain = (list) =>
      list.map((row) => JSON.stringify(names.map((name) => row[name]))).sort();
    assert.deepEqual(plain(after[table]), plain(old), `${table} keeps its rows`);
  }
}

export default async function aReleasedDatabaseIsUpgradedInPlace() {
  sql(`drop database if exists ${database} with (force)`);
  sql(`create database ${database}`);
  const files = readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  here(
    'create table flare_migrations(name text primary key, hash text not null, applied_at timestamptz not null default now())',
  );
  for (const name of files.filter((file) => file <= released)) {
    here(read(name));
    here(`insert into flare_migrations(name, hash) values ('${name}', '${hash(read(name))}')`);
  }
  here(readFileSync(new URL('upgrade.sql', import.meta.url), 'utf8'));
  const tables = here(
    "select tablename from pg_tables where schemaname = 'public' and tablename <> 'flare_migrations'",
  ).split('\n');
  const before = rows(tables);
  assert.equal(before.messages.length, 16);

  assert.match(flareServer('migrate', database), /Applied /);
  assert.match(flareServer('migrate', database), /up to date/);
  const applied = here('select name, hash from flare_migrations order by name').split('\n');
  assert.deepEqual(
    applied,
    files.map((name) => `${name}|${hash(read(name))}`),
  );
  kept(before, rows(tables), {});

  kill();
  try {
    await start(database);
    const token = `fl_${'upgrade-aDevelopment'.padEnd(43, '0')}`;
    const { data } = await get('/emails', { token });
    assert.equal(data.length, 4, 'a key of the old version reads the emails of its environment');
    const [domain] = (await get('/domains', { token })).data;
    assert.equal(domain.name, 'upgrade.example.com');
  } finally {
    kill();
    await start();
  }
  sql(`drop database ${database} with (force)`);
}

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connectDatabase } from '@flare/db';
import type { Sql } from '@flare/db';
import { applyMigrations } from '../../../packages/db/src/migrations.js';
import { integrationTargets } from './targets.mjs';

const { databaseUrl } = integrationTargets();
const name = `migrating_${randomUUID().replaceAll('-', '')}`;
const admin = connectDatabase(databaseUrl, { max: 1 }).client;
let database: Sql;

async function apply(files: Record<string, string>) {
  const reserved = await database.reserve();
  try {
    return await applyMigrations(
      reserved,
      Object.entries(files).map(([file, sql]) => ({ name: file, sql })),
    );
  } finally {
    await reserved`select pg_advisory_unlock_all()`;
    reserved.release();
  }
}

beforeAll(async () => {
  await admin.unsafe(`create database ${name}`);
  const url = new URL(databaseUrl);
  url.pathname = name;
  database = connectDatabase(url.href, { max: 4 }).client;
  await database`create table letters (id int)`;
});

afterAll(async () => {
  await database.end();
  await admin.unsafe(`drop database ${name} with (force)`);
  await admin.end();
});

it('retries while a table is busy and lets writes through in between', async () => {
  const reader = await database.reserve();
  await reader`begin`;
  await reader`select * from letters`;
  const applied = apply({ '0001_size.sql': 'ALTER TABLE letters ADD COLUMN size int;' });
  let slowest = 0;
  for (let index = 0; index < 15; index++) {
    const started = performance.now();
    await database`insert into letters (id) values (${index})`;
    slowest = Math.max(slowest, performance.now() - started);
    await sleep(100);
  }
  await reader`commit`;
  reader.release();
  expect(await applied).toEqual(['0001_size.sql']);
  expect(slowest).toBeLessThan(1500);
});

it('keeps applied files when a later one fails', async () => {
  const first = { '0002_first.sql': 'CREATE TABLE first (id int);' };
  await expect(
    apply({ ...first, '0003_second.sql': 'CREATE TABLE second (id int); SELECT missing();' }),
  ).rejects.toThrow('missing');
  const [row] =
    await database`select to_regclass('first') is not null as first, to_regclass('second') is not null as second`;
  expect(row).toEqual({ first: true, second: false });
  expect(await apply({ ...first, '0003_second.sql': 'CREATE TABLE second (id int);' })).toEqual([
    '0003_second.sql',
  ]);
  await expect(apply({ '0002_first.sql': 'SELECT 1;' })).rejects.toThrow('0002_first.sql');
});

it('rebuilds an index that an earlier attempt left unfinished', async () => {
  await database`insert into letters (id) values (900), (900)`;
  const files = {
    '0004_indexes.concurrent.sql':
      'CREATE INDEX letters_size ON letters(size);\nCREATE UNIQUE INDEX letters_id ON letters(id);\n',
  };
  await expect(apply(files)).rejects.toThrow('letters_id');
  await database`delete from letters where id = 900`;
  expect(await apply(files)).toEqual(['0004_indexes.concurrent.sql']);
  const indexes =
    await database`select indisvalid from pg_index where indrelid = 'letters'::regclass`;
  expect(indexes.map((row) => row.indisvalid)).toEqual([true, true]);
});

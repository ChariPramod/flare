import assert from 'node:assert/strict';
import { dump, flareServer, get, kill, signIn, sql, start } from './stack.mjs';

const database = 'flare_restored';

const counts = (name) =>
  sql(
    `select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', table_name), false, true, '')))[1]
     from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
    name,
  );

export default async function aBackupOpensInASecondDatabase() {
  const emails = await get('/emails');
  kill();
  const before = counts();
  sql(`drop database if exists ${database} with (force)`);
  sql(`create database ${database}`);
  sql(dump(), database);
  assert.equal(counts(database), before, 'every table has the same number of rows');
  assert.match(flareServer('migrate', database), /up to date/);

  try {
    await start(database);
    await signIn();
    assert.deepEqual(
      (await get('/emails')).data.map(({ id }) => id),
      emails.data.map(({ id }) => id),
    );
    const { html, text } = await get(`/emails/${emails.data[0].id}`);
    assert.ok(html ?? text, 'the content of an email can be read');
  } finally {
    kill();
    await start();
  }
  sql(`drop database ${database} with (force)`);
}

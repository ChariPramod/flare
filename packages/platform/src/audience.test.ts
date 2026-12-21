import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { connectDatabase, withTenant } from '../../db/src/index.js';
import type { Sql } from '../../db/src/index.js';
import {
  changeContacts,
  contactActivity,
  contactDetail,
  contactSummary,
  exportContacts,
  listContacts,
  previewSegment,
  retireAudience,
  saveContactList,
  updatePreferences,
  upsertContact,
} from './audience.js';

let db: PGlite, server: PGLiteSocketServer, sql: Sql;
const tenant = { orgId: randomUUID(), environmentId: randomUUID() };
const foreign = { orgId: randomUUID(), environmentId: randomUUID() };
const add = async (email: string, first = '', properties = {}, scope = tenant) =>
  String(
    (
      await withTenant(sql, scope, (tx) =>
        upsertContact(tx, scope, { email, first_name: first, last_name: '', properties }),
      )
    ).id,
  );
const page = { q: '', page: 1, limit: 25 };
const emails = (rows: Iterable<Record<string, unknown>>) =>
  [...rows].map((row) => String(row.email)).sort();

beforeAll(async () => {
  db = await PGlite.create();
  await db.exec('SET client_min_messages = error');
  for (const file of readdirSync('packages/db/migrations')
    .sort()
    .filter((name) => name.endsWith('.sql') && !name.startsWith('0000')))
    await db.exec(readFileSync(`packages/db/migrations/${file}`, 'utf8'));
  await db.query("insert into organizations(id,name,slug) values($1,'A','a'),($2,'B','b')", [
    tenant.orgId,
    foreign.orgId,
  ]);
  await db.query(
    "insert into environments(id,org_id,name) values($1,$2,'Development'),($3,$4,'Development')",
    [tenant.environmentId, tenant.orgId, foreign.environmentId, foreign.orgId],
  );
  server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await server.start();
  sql = connectDatabase(`postgres://postgres:postgres@${server.getServerConn()}/postgres`, {
    max: 1,
  }).client;
  sql.options.onnotice = () => undefined;
}, 30000);
beforeEach(async () => {
  await sql`truncate contacts,contact_properties,contact_lists,audience_segments,audience_topics,suppressions,event_outbox,broadcasts cascade`;
});
afterAll(async () => {
  await sql.end();
  await server.stop();
  await db.close();
});

it('separates subscribed, unsubscribed and blocked contacts and counts each once', async () => {
  await add('ada@example.com', 'Ada');
  const left = await add('left@example.com', 'Lee');
  await add('bounced@example.com');
  await add('other@example.com', '', {}, foreign);
  await updatePreferences(sql, tenant, left, { unsubscribed: true });
  await sql`insert into suppressions(org_id,address,reason) values(${tenant.orgId},'bounced@example.com','hard_bounce'),(${tenant.orgId},'left@example.com','manual')`;
  for (const [status, email] of [
    ['subscribed', 'ada@example.com'],
    ['unsubscribed', 'left@example.com'],
    ['blocked', 'bounced@example.com'],
  ] as const) {
    const found = await listContacts(sql, tenant, { ...page, status });
    expect(emails(found.data)).toEqual([email]);
    expect(found.total).toBe(1);
  }
  expect(await contactSummary(sql, tenant)).toEqual({
    total: 3,
    subscribed: 1,
    unsubscribed: 1,
    blocked: 1,
    added_30d: 3,
    unsubscribed_30d: 1,
  });
});

it('records when a contact left and clears it when they come back', async () => {
  const id = await add('ada@example.com');
  const at = async () =>
    (await sql`select unsubscribed_at from contacts where id=${id}`)[0]!.unsubscribed_at;
  expect(await at()).toBeNull();
  await updatePreferences(sql, tenant, id, { unsubscribed: true });
  const first = await at();
  expect(first).toBeInstanceOf(Date);
  await updatePreferences(sql, tenant, id, { unsubscribed: true });
  expect(await at()).toEqual(first);
  await updatePreferences(sql, tenant, id, { unsubscribed: false });
  expect(await at()).toBeNull();
});

it('does not count people who were added already unsubscribed as recent opt-outs', async () => {
  await withTenant(sql, tenant, (tx) =>
    upsertContact(tx, tenant, {
      email: 'old@example.com',
      first_name: '',
      last_name: '',
      properties: {},
      unsubscribed: true,
    }),
  );
  expect(await contactSummary(sql, tenant)).toMatchObject({ unsubscribed: 1, unsubscribed_30d: 0 });
});

it('searches full names and treats wildcard characters as text', async () => {
  await add('a_b@example.com', 'Ada');
  await add('axb@example.com', 'Max');
  expect(emails((await listContacts(sql, tenant, { ...page, q: 'a_b' })).data)).toEqual([
    'a_b@example.com',
  ]);
  expect((await listContacts(sql, tenant, { ...page, q: '%' })).total).toBe(0);
});

it('changes only the chosen contacts of the same environment', async () => {
  const mine = await add('mine@example.com'),
    kept = await add('kept@example.com'),
    theirs = await add('theirs@example.com', '', {}, foreign);
  const list = String((await saveContactList(sql, tenant, 'Friends')).id);
  const ids = [mine, theirs];
  const change = { ids, list_id: list };
  expect(await changeContacts(sql, tenant, { action: 'add_to_list', ...change })).toEqual({
    changed: 1,
  });
  expect(emails((await listContacts(sql, tenant, { ...page, list_id: list })).data)).toEqual([
    'mine@example.com',
  ]);
  expect((await contactDetail(sql, tenant, mine)).lists).toEqual([{ id: list, name: 'Friends' }]);
  expect(await changeContacts(sql, tenant, { action: 'remove_from_list', ...change })).toEqual({
    changed: 1,
  });
  expect(await changeContacts(sql, tenant, { action: 'unsubscribe', ids })).toEqual({ changed: 1 });
  expect(await changeContacts(sql, tenant, { action: 'delete', ids })).toEqual({ changed: 1 });
  expect(emails((await listContacts(sql, tenant, page)).data)).toEqual(['kept@example.com']);
  expect((await listContacts(sql, foreign, { ...page, status: 'subscribed' })).total).toBe(1);
  await expect(contactDetail(sql, foreign, kept)).rejects.toThrow('not found');
  await expect(contactActivity(sql, foreign, kept)).rejects.toThrow('not found');
});

it('exports the filtered contacts with their fields and defuses spreadsheet formulas', async () => {
  await sql`insert into contact_properties(org_id,environment_id,name,type) values(${tenant.orgId},${tenant.environmentId},'plan','string')`;
  await add('ada@example.com', '=1+1', { plan: 'pro' });
  await add('left@example.com');
  const [header, ...rows] = (await exportContacts(sql, tenant, { q: 'ada' })).split('\r\n');
  expect(header).toBe(
    '"email","first_name","last_name","unsubscribed","unsubscribed_at","blocked_reason","added_at","plan"',
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatch(/^"ada@example.com","'=1\+1","","false","","",".+","pro"$/);
});

it('renames and removes lists, frees the name and protects campaigns in flight', async () => {
  const id = String((await saveContactList(sql, tenant, 'News')).id);
  await expect(saveContactList(sql, tenant, 'News')).rejects.toThrow('already exists');
  await saveContactList(sql, tenant, 'Monthly news', id);
  const other = String((await saveContactList(sql, tenant, 'News')).id);
  await expect(saveContactList(sql, tenant, 'News', id)).rejects.toThrow('already exists');
  await expect(retireAudience(sql, foreign, 'list', id)).rejects.toThrow('not found');
  const template = randomUUID();
  await sql`insert into email_templates(id,org_id,environment_id,name,identifier) values(${template},${tenant.orgId},${tenant.environmentId},'T','t')`;
  await sql`insert into template_versions(org_id,environment_id,template_id,version,subject,html,variables) values(${tenant.orgId},${tenant.environmentId},${template},1,'S','<p>x</p>','{}')`;
  await sql`insert into broadcasts(org_id,environment_id,name,sender,template_id,template_version,list_id,status,scheduled_at) values(${tenant.orgId},${tenant.environmentId},'Launch','a@example.com',${template},1,${id},'scheduled',now())`;
  await expect(retireAudience(sql, tenant, 'list', id)).rejects.toThrow('Launch');
  await sql`update broadcasts set status='canceled'`;
  expect(await retireAudience(sql, tenant, 'list', id)).toEqual({ id, deleted: true });
  await expect(retireAudience(sql, tenant, 'list', id)).rejects.toThrow('not found');
  await retireAudience(sql, tenant, 'list', other);
  await saveContactList(sql, tenant, 'News');
});

it('counts a segment before it is saved', async () => {
  await add('ada@one.example');
  const left = await add('lee@one.example');
  await add('max@two.example');
  await updatePreferences(sql, tenant, left, { unsubscribed: true });
  const preview = await previewSegment(sql, tenant, {
    mode: 'all',
    rules: [{ field: 'email', op: 'contains', value: '@one.example' }],
  });
  expect(preview).toMatchObject({ total: 2, subscribed: 1 });
  expect(emails(preview.sample)).toEqual(['ada@one.example', 'lee@one.example']);
});

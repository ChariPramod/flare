import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connectDatabase } from '../../db/src/index.js';
import type { Sql } from '../../db/src/index.js';
import { pendingInvites, requestSummary, suppressionSummary } from './summaries.js';

let db: PGlite, server: PGLiteSocketServer, sql: Sql;
const tenant = { orgId: randomUUID(), environmentId: randomUUID() };
const foreign = { orgId: randomUUID(), environmentId: randomUUID() };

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
afterAll(async () => {
  await sql.end();
  await server.stop();
  await db.close();
});

it('counts blocked addresses by reason inside one organization', async () => {
  expect(await suppressionSummary(sql, tenant)).toEqual({ total: 0, reasons: [] });
  await sql`insert into suppressions(org_id,address,reason) values(${tenant.orgId},'a@example.com','manual'),(${tenant.orgId},'b@example.com','hard_bounce'),(${tenant.orgId},'c@example.com','hard_bounce'),(${foreign.orgId},'d@example.com','complaint')`;
  expect(await suppressionSummary(sql, tenant)).toEqual({
    total: 3,
    reasons: [
      { reason: 'hard_bounce', count: 2 },
      { reason: 'manual', count: 1 },
    ],
  });
});

it('counts the requests of the last 24 hours by status class', async () => {
  const log = (scope: typeof tenant, status: number, hours: number) =>
    sql`insert into request_logs(id,org_id,environment_id,method,path,status,latency_ms,created_at) values(${randomUUID()},${scope.orgId},${scope.environmentId},'GET','/v1/emails',${status},3,now()-make_interval(hours=>${hours}))`;
  await log(tenant, 200, 1);
  await log(tenant, 201, 2);
  await log(tenant, 404, 3);
  await log(tenant, 500, 30);
  await log(foreign, 503, 1);
  expect(await requestSummary(sql, tenant)).toEqual({
    window_hours: 24,
    total: 3,
    classes: [
      { status_class: 2, count: 2 },
      { status_class: 4, count: 1 },
    ],
  });
});

it('lists each open invitation once and never its token', async () => {
  const invite = (org: string, email: string, days: number, accepted = false) =>
    sql`insert into invites(org_id,email,role,token_hash,expires_at,accepted_at) values(${org},${email},'viewer',${randomUUID()},now()+make_interval(days=>${days}),${accepted ? new Date() : null})`;
  await invite(tenant.orgId, 'twice@example.com', 3);
  await invite(tenant.orgId, 'twice@example.com', 7);
  await invite(tenant.orgId, 'joined@example.com', 7, true);
  await invite(tenant.orgId, 'late@example.com', -1);
  await invite(foreign.orgId, 'other@example.com', 7);
  const open = await pendingInvites(sql, tenant);
  expect(open.map((row) => row.email)).toEqual(['twice@example.com']);
  expect(Object.keys(open[0]!).sort()).toEqual(['email', 'expires_at', 'id', 'role']);
});

import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectDatabase } from '../../db/src/index.js';
import type { Sql } from '../../db/src/index.js';
import type { Principal } from '../../shared/src/index.js';
import { redriveDeadLetter } from './dead-letters.js';
import { parseInbound } from './inbound.js';

const orgId = randomUUID(),
  environmentId = randomUUID(),
  domainId = randomUUID(),
  userId = randomUUID(),
  inboundId = randomUUID(),
  ruleId = randomUUID(),
  forwardId = randomUUID();
const principal: Principal = {
  orgId,
  environmentId,
  actorId: userId,
  role: 'admin',
  kind: 'session',
  permission: 'full_access',
  production: false,
};
const unavailable = {
  get: vi.fn().mockRejectedValue(new Error('storage is down')),
} as unknown as Parameters<typeof parseInbound>[1];
let db: PGlite, server: PGLiteSocketServer, sql: Sql;

beforeAll(async () => {
  db = await PGlite.create();
  await db.exec('SET client_min_messages = error');
  for (const file of readdirSync('packages/db/migrations')
    .sort()
    .filter((file) => file.endsWith('.sql') && !file.startsWith('0000')))
    await db.exec(readFileSync(`packages/db/migrations/${file}`, 'utf8'));
  server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await server.start();
  sql = connectDatabase(`postgres://postgres:postgres@${server.getServerConn()}/postgres`, {
    max: 1,
  }).client;
  sql.options.onnotice = () => undefined;
  await sql`insert into organizations(id,name,slug) values(${orgId},'Recovery','recovery')`;
  await sql`insert into environments(id,org_id,name) values(${environmentId},${orgId},'Development')`;
  await sql`insert into users(id,email,name) values(${userId},'recovery@example.test','Recovery')`;
  await sql`insert into domains(id,org_id,environment_id,name,status,receiving,dkim_selector,dkim_public,dkim_private_cipher) values(${domainId},${orgId},${environmentId},'example.com','verified',true,'fixture','fixture','fixture')`;
  await sql`insert into forwarding_rules(id,org_id,environment_id,domain_id,sender,destinations) values(${ruleId},${orgId},${environmentId},${domainId},'a@example.com',${sql.json(['b@example.net'])})`;
}, 60000);
afterAll(async () => {
  await sql?.end();
  await server?.stop();
  await db?.close();
});
beforeEach(async () => {
  await sql`delete from inbound_forwards`;
  await sql`delete from inbound_attempts`;
  await sql`delete from inbound_messages`;
  await sql`insert into inbound_messages(id,org_id,environment_id,domain_id,postal_id,content_hash,mail_from,rcpt_to,raw_key,size,status,attempts,error,next_attempt_at) values(${inboundId},${orgId},${environmentId},${domainId},'1','hash','ada@example.org','support@example.com','raw',10,'failed',128,'Inbound parsing or storage failed',now()+interval '1 hour')`;
  await sql`insert into inbound_attempts(org_id,environment_id,inbound_id,ordinal,status) select ${orgId},${environmentId},${inboundId},ordinal,'failed' from generate_series(1,128) ordinal`;
});

it('gives a redriven inbound message all its attempts again', async () => {
  await redriveDeadLetter(sql, principal, 'inbound', inboundId);
  const [redriven] =
    await sql`select status,attempts,next_attempt_at<=now() as due from inbound_messages`;
  expect(redriven).toEqual({ status: 'pending', attempts: 0, due: true });

  await expect(parseInbound(sql, unavailable, inboundId)).rejects.toThrow('storage is down');
  expect(await sql`select status,attempts from inbound_messages`).toEqual([
    { status: 'pending', attempts: 1 },
  ]);
  expect(await sql`select ordinal from inbound_attempts`).toEqual([{ ordinal: 1 }]);
  await expect(redriveDeadLetter(sql, principal, 'inbound', inboundId)).rejects.toMatchObject({
    status: 409,
  });
  expect(await sql`select ordinal from inbound_attempts`).toHaveLength(1);
});

it('gives a redriven forward all its attempts again', async () => {
  await sql`insert into inbound_forwards(id,org_id,environment_id,inbound_id,rule_id,rule,status,attempts) values(${forwardId},${orgId},${environmentId},${inboundId},${ruleId},'{}','failed',128)`;
  await redriveDeadLetter(sql, principal, 'forward', forwardId);
  expect(await sql`select status,attempts from inbound_forwards`).toEqual([
    { status: 'pending', attempts: 0 },
  ]);
});

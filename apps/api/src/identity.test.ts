import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { Response } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectDatabase } from '@flare/db';
import type { Sql } from '@flare/db';
import { listSendingPolicyAudit } from '@flare/mail';
import { can } from '@flare/shared';
import type { AuthRequest } from './context.js';

const state = vi.hoisted(() => ({
  sql: undefined as unknown,
  used: new Map<string, number>(),
  send: vi.fn(async () => true),
}));
vi.mock('./context.js', () => ({
  config: { JWT_SECRET: 'test', FLARE_ENCRYPTION_KEY: '' },
  logger: { error: vi.fn() },
  parse: (schema: { parse: (value: unknown) => unknown }, value: unknown) => schema.parse(value),
  redis: {
    eval: async (_script: string, _keys: number, key: string, _rate: number, burst: number) => {
      const used = (state.used.get(key) ?? 0) + 1;
      state.used.set(key, used);
      return [used <= burst ? 1 : 0, Math.max(0, burst - used), 1000, 1000];
    },
  },
  get sql() {
    return state.sql;
  },
}));
vi.mock('./account-email.js', () => ({ accountMessage: vi.fn(), sendAccountEmail: state.send }));
import { IdentityController } from './identity.js';

const controller = new IdentityController();
const response = { setHeader: vi.fn() } as unknown as Response;
let db: PGlite, server: PGLiteSocketServer, sql: Sql;
let orgId: string, environmentId: string;

const request = (role: 'admin' | 'viewer') =>
  ({
    principal: {
      orgId,
      environmentId,
      actorId: randomUUID(),
      sessionId: randomUUID(),
      kind: 'session',
      role,
      production: false,
    },
  }) as unknown as AuthRequest;
const invite = (email: string) =>
  controller.invite(request('admin'), { email, role: 'viewer' }, response);

beforeAll(async () => {
  db = await PGlite.create();
  await db.exec('SET client_min_messages = error');
  const directory = new URL('../../../packages/db/migrations/', import.meta.url);
  for (const file of readdirSync(directory)
    .sort()
    .filter((name) => name.endsWith('.sql') && !name.startsWith('0000')))
    await db.exec(readFileSync(new URL(file, directory), 'utf8'));
  server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await server.start();
  sql = connectDatabase(`postgres://postgres:postgres@${server.getServerConn()}/postgres`, {
    max: 1,
  }).client;
  sql.options.onnotice = () => undefined;
  state.sql = sql;
}, 60000);
beforeEach(async () => {
  vi.stubEnv('WEB_ORIGIN', 'https://flare.example');
  state.used.clear();
  state.send.mockClear();
  await sql`truncate organizations,users cascade`;
  [orgId, environmentId] = [randomUUID(), randomUUID()];
  await sql`insert into organizations(id,name,slug) values(${orgId},'Acme','acme')`;
  await sql`insert into environments(id,org_id,name) values(${environmentId},${orgId},'Development')`;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await sql?.end();
  await server?.stop();
  await db?.close();
});

it('keeps staff actions out of the audit log a client reads', async () => {
  await sql`insert into audit_logs(org_id,actor_id,action,metadata) values
    (${orgId},'staff','operator.sending_policy.updated','{"reason":"Internal words"}'),
    (${orgId},'system','operator.sending_policy.auto_suspended','{}'),
    (${orgId},'member','member.joined','{}')`;
  const rows = await controller.auditLogs(request('viewer'));
  expect(rows.map((row) => row.action)).toEqual(['member.joined']);
  expect(JSON.stringify(rows)).not.toContain('Internal words');
  expect(await listSendingPolicyAudit(sql, orgId)).toHaveLength(2);
});

it('emails an invitation once and only returns a link after that', async () => {
  expect(await invite('Ben@acme.test')).toMatchObject({
    email: 'ben@acme.test',
    email_sent: true,
  });
  const again = await invite('ben@acme.test');
  expect(again.email_sent).toBe(false);
  expect(again.accept_url).toContain('/invite?token=');
  expect(state.send).toHaveBeenCalledTimes(1);
  await sql`update invites set expires_at=now()-interval '1 minute'`;
  expect((await invite('ben@acme.test')).email_sent).toBe(true);
});

it('sends no invitation email while the organization is suspended', async () => {
  await sql`update sending_policies set state='suspended' where org_id=${orgId}`;
  const result = await invite('ben@acme.test');
  expect(result.email_sent).toBe(false);
  expect(result.accept_url).toContain('/invite?token=');
  expect(state.send).not.toHaveBeenCalled();
});

it('limits invitations for the whole organization', async () => {
  for (let index = 0; index < 50; index++) await invite(`person${index}@acme.test`);
  await expect(invite('one-more@acme.test')).rejects.toMatchObject({ status: 429 });
  expect(await sql`select id from invites`).toHaveLength(50);
  expect(state.send).toHaveBeenCalledTimes(50);
});

it('lists open invitations without their token, for people who manage the team only', async () => {
  await invite('ben@acme.test');
  await sql`insert into organizations(id,name,slug) values(${randomUUID()},'Other','other')`;
  const [row, ...rest] = await controller.invites(request('admin'));
  expect(rest).toEqual([]);
  expect(row).toMatchObject({ email: 'ben@acme.test', role: 'viewer' });
  expect(Object.keys(row!).sort()).toEqual(['email', 'expires_at', 'id', 'role']);
  expect(Reflect.getMetadata('access', IdentityController.prototype.invites)).toBe('manage_team');
  expect(can(request('viewer').principal, 'manage_team')).toBe(false);
  await sql`update invites set expires_at=now()-interval '1 minute'`;
  expect(await controller.invites(request('admin'))).toEqual([]);
});

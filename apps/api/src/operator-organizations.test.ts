import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectDatabase } from '@flare/db';
import type { Sql } from '@flare/db';
import { hashToken } from '@flare/shared';
import type { OperatorActor } from '@flare/mail';

vi.mock('./context.js', () => ({
  config: { JWT_SECRET: 'test', FLARE_OPERATOR_USER_IDS: '', FLARE_ENCRYPTION_KEY: '' },
  logger: { error: vi.fn() },
  parse: vi.fn(),
  redis: {},
  sql: vi.fn(),
}));
vi.mock('./rate-limit.js', () => ({ enforceLimit: vi.fn() }));
import { OperatorController, onboardSchema } from './operator.js';
import { OperatorGuard } from './operator-auth.js';
import { platformHealth } from './operator-health.js';
import { emailInvite, invitationMessage } from './operator-invite.js';
import {
  getOrganization,
  inviteOwner,
  listOrganizations,
  onboardOrganization,
} from './operator-organizations.js';

const actor: OperatorActor = {
  actorId: randomUUID(),
  sessionId: randomUUID(),
  authorize: vi.fn(async () => undefined),
};
let db: PGlite, server: PGLiteSocketServer, sql: Sql;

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
}, 60000);
beforeEach(async () => {
  vi.stubEnv('WEB_ORIGIN', 'https://flare.example');
  vi.stubEnv('FLARE_ACCOUNT_EMAIL_FROM', '');
  vi.mocked(actor.authorize).mockReset().mockResolvedValue(undefined);
  await sql`truncate organizations,users,mail_engine,mail_routes cascade`;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await sql?.end();
  await server?.stop();
  await db?.close();
});

async function sentMail(orgId: string, addresses: string[], sandbox = false) {
  const [environment] =
    await sql`select id from environments where org_id=${orgId} and name='Production'`;
  const domain = randomUUID(),
    message = randomUUID();
  await sql`insert into domains(id,org_id,environment_id,name,status,dkim_selector,dkim_public,dkim_private_cipher) values(${domain},${orgId},${environment!.id},${`${domain}.example`},'verified','flare','x','x')`;
  await sql`insert into messages(id,org_id,environment_id,domain_id,request,envelope_from,status,scheduled_at,sandbox) values(${message},${orgId},${environment!.id},${domain},'{"subject":"News"}','a@b.example','sent',now(),${sandbox})`;
  for (const address of addresses) {
    await sql`insert into message_recipients(org_id,environment_id,message_id,address,kind,status) values(${orgId},${environment!.id},${message},${address},'to','sent')`;
    if (!sandbox)
      await sql`insert into sending_quota(org_id,environment_id,message_id,recipient,state,consumed_at) values(${orgId},${environment!.id},${message},${address},'consumed',now())`;
  }
  return { environmentId: String(environment!.id), message };
}
async function feedback(
  orgId: string,
  mail: { environmentId: string; message: string },
  type: string,
  recipient: string,
) {
  await sql`insert into delivery_events(org_id,environment_id,message_id,type,recipient,source,source_id,data) values(${orgId},${mail.environmentId},${mail.message},${type},${recipient},'postal',${randomUUID()},'{}')`;
}

it('requires the operator guard and a recent step-up on every new endpoint', () => {
  expect(Reflect.getMetadata('__guards__', OperatorController)).toEqual([OperatorGuard]);
  for (const name of [
    'organizations',
    'onboard',
    'organization',
    'ownerInvite',
    'health',
  ] as const) {
    const handler = OperatorController.prototype[name];
    expect(Reflect.getMetadata('path', handler)).toBeTruthy();
    expect(Reflect.getMetadata('operatorWithoutStepUp', handler)).toBeUndefined();
  }
});

it('creates an organization that is ready to use, with one owner invitation', async () => {
  const created = await onboardOrganization(sql, actor, {
    name: 'Café & Événements',
    owner_email: 'ana@acme.test',
  });
  expect(created).toMatchObject({
    slug: 'cafe-evenements',
    invite: { email: 'ana@acme.test', role: 'owner', email_sent: false },
  });
  const token = new URL(created.invite.accept_url).searchParams.get('token')!;
  const [invite] = await sql`select * from invites where org_id=${created.id}`;
  expect(invite).toMatchObject({ role: 'owner', token_hash: hashToken(token), accepted_at: null });
  const environments =
    await sql`select name from environments where org_id=${created.id} order by name`;
  expect(environments.map((row) => row.name)).toEqual(['Development', 'Production']);
  const [policy] = await sql`select state from sending_policies where org_id=${created.id}`;
  expect(policy!.state).toBe('pending_review');
  const [entry] = await sql`select * from audit_logs where org_id=${created.id}`;
  expect(entry).toMatchObject({
    actor_id: actor.actorId,
    action: 'operator.organization.created',
    metadata: { owner_email: 'ana@acme.test', session_id: actor.sessionId },
  });
  expect(JSON.stringify(entry)).not.toContain(token);
  expect(actor.authorize).toHaveBeenCalledTimes(2);
});

it('keeps names unique and gives similar names their own slug', async () => {
  const input = { name: 'Acme', owner_email: 'ana@acme.test' };
  await onboardOrganization(sql, actor, input);
  await expect(onboardOrganization(sql, actor, { ...input, name: 'ACME' })).rejects.toMatchObject({
    status: 409,
  });
  expect(await onboardOrganization(sql, actor, { ...input, name: 'Acme!' })).toMatchObject({
    slug: 'acme-2',
  });
});

it('leaves nothing behind when the operator proof expires before the end', async () => {
  vi.mocked(actor.authorize)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('expired'));
  await expect(
    onboardOrganization(sql, actor, { name: 'Acme', owner_email: 'ana@acme.test' }),
  ).rejects.toThrow('expired');
  expect(await sql`select id from organizations`).toHaveLength(0);
});

it.each([
  { name: '', owner_email: 'ana@acme.test' },
  { name: 'Acme\r\nBcc: x@y.example', owner_email: 'ana@acme.test' },
  { name: 'Acme', owner_email: 'not an address' },
  { name: 'Acme', owner_email: 'ana@acme.test', role: 'admin' },
])('rejects invalid onboarding input', (input) => {
  expect(onboardSchema.safeParse(input).success).toBe(false);
});

it('replaces the owner invitation only while the organization has no members', async () => {
  const created = await onboardOrganization(sql, actor, {
    name: 'Acme',
    owner_email: 'ana@acme.test',
  });
  const again = await inviteOwner(sql, actor, created.id, 'bea@acme.test');
  expect(again).toMatchObject({ email: 'bea@acme.test', role: 'owner' });
  const open = await sql`select email from invites where expires_at>now()`;
  expect(open.map((row) => row.email)).toEqual(['bea@acme.test']);
  const [user] =
    await sql`insert into users(email,name) values('ana@acme.test','Ana') returning id`;
  await sql`insert into memberships(org_id,user_id,role) values(${created.id},${user!.id},'owner')`;
  await expect(inviteOwner(sql, actor, created.id, 'eve@acme.test')).rejects.toMatchObject({
    status: 409,
  });
  await expect(inviteOwner(sql, actor, randomUUID(), 'eve@acme.test')).rejects.toMatchObject({
    status: 404,
  });
});

const everything = { q: '', page: 1, limit: 25 };
it('reports volume, bounces and complaints per organization without mixing them', async () => {
  const acme = await onboardOrganization(sql, actor, { name: 'Acme', owner_email: 'a@a.test' });
  const other = await onboardOrganization(sql, actor, { name: 'Other', owner_email: 'o@o.test' });
  const mail = await sentMail(acme.id, ['1@x.test', '2@x.test', '3@x.test', '4@x.test']);
  await feedback(acme.id, mail, 'bounced', '1@x.test');
  await feedback(acme.id, mail, 'bounced', '1@x.test');
  await feedback(acme.id, mail, 'complained', '2@x.test');
  const captured = await sentMail(other.id, ['9@x.test'], true);
  await feedback(other.id, captured, 'bounced', '9@x.test');
  await sql`update sending_policies set state='approved',marketing_enabled=true,route_bindings='{"marketing":{"id":"x","revision":1}}' where org_id=${acme.id}`;
  const { data: rows, total } = await listOrganizations(sql, everything);
  expect(total).toBe(2);
  expect(rows.map((row) => row.name)).toEqual(['Acme', 'Other']);
  expect(rows[0]).toMatchObject({
    state: 'approved',
    transactional_approved: false,
    marketing_approved: true,
    recipients_24h: 4,
    recipients_30d: 4,
    bounced_30d: 1,
    complained_30d: 1,
    bounce_rate: 0.25,
    complaint_rate: 0.25,
    verified_domains: 1,
    members: 0,
  });
  expect(rows[1]).toMatchObject({ recipients_30d: 0, bounced_30d: 0, bounce_rate: 0 });
  const detail = await getOrganization(sql, other.id);
  expect(detail).toMatchObject({
    name: 'Other',
    environments: [
      { name: 'Development', delivery_mode: 'live' },
      { name: 'Production', delivery_mode: 'live' },
    ],
    invites: [{ email: 'o@o.test', role: 'owner', expired: false }],
    member_list: [],
    campaigns: [],
    failures: [],
  });
  expect(JSON.stringify(detail)).not.toContain('token');
  await expect(getOrganization(sql, randomUUID())).rejects.toMatchObject({ status: 404 });
});

it('pages and searches organizations by name', async () => {
  for (const name of ['Cedar', 'acorn', 'Birch_1'])
    await onboardOrganization(sql, actor, { name, owner_email: 'a@a.test' });
  const names = async (input: Partial<typeof everything>) => {
    const { data, total } = await listOrganizations(sql, { ...everything, ...input });
    return [total, ...data.map((row) => (row as unknown as { name: string }).name)];
  };
  expect(await names({ limit: 2 })).toEqual([3, 'acorn', 'Birch_1']);
  expect(await names({ limit: 2, page: 2 })).toEqual([3, 'Cedar']);
  expect(await names({ q: 'h_' })).toEqual([1, 'Birch_1']);
  expect(await names({ q: 'nobody' })).toEqual([0]);
});

it('still shows a client when counting its mail takes too long', async () => {
  const acme = await onboardOrganization(sql, actor, { name: 'Acme', owner_email: 'a@a.test' });
  await sql.unsafe(`alter table sending_quota rename to sending_quota_kept;
    create function too_slow() returns setof sending_quota_kept language plpgsql as $$ begin raise exception using errcode='57014'; end $$;
    create view sending_quota as select * from too_slow()`);
  try {
    const { data } = await listOrganizations(sql, everything);
    expect(data).toMatchObject([
      { name: 'Acme', recipients_30d: null, bounced_30d: 0, bounce_rate: null },
    ]);
    expect(await getOrganization(sql, acme.id)).toMatchObject({
      state: 'pending_review',
      recipients_24h: null,
      invites: [{ email: 'a@a.test' }],
      failures: [],
    });
  } finally {
    await sql.unsafe(`drop view sending_quota; drop function too_slow();
      alter table sending_quota_kept rename to sending_quota`);
  }
});

it('summarizes the platform queues, engine, transports and alerts', async () => {
  expect(await platformHealth(sql, [])).toMatchObject({
    engine: null,
    mail: { waiting: 0, oldest_seconds: 0, failed_last_hour: 0 },
    webhooks: { waiting: 0 },
    received: { waiting: 0 },
    transports: [],
    alerts: { open: 0, latest: [] },
  });
  const acme = await onboardOrganization(sql, actor, { name: 'Acme', owner_email: 'a@a.test' });
  const waiting = await sentMail(acme.id, ['1@x.test']);
  await sql`update messages set status='queued',scheduled_at=now()-interval '2 minutes',next_attempt_at=now()-interval '2 minutes' where id=${waiting.message}`;
  const failed = await sentMail(acme.id, ['2@x.test']);
  await sql`update messages set status='failed',delivery_finished_at=now() where id=${failed.message}`;
  await sql`insert into transport_attempts(org_id,environment_id,message_id,provider,instance_id,ordinal,status,recipients,error) values(${acme.id},${failed.environmentId},${failed.message},'smtp','one',1,'permanent_failure','[]','Refused')`;
  await sql`insert into mail_engine(id,engine,renewed_at) values(1,'rust',now()-interval '1 minute')`;
  await sql`insert into operation_alerts(org_id,environment_id,kind,resource_id,message) values(${acme.id},${failed.environmentId},'queue_depth',${randomUUID()},'Queue is long')`;
  await sql`insert into mail_routes(id,revision,name,traffic_class,trust_tier,transport_instances,instance_snapshot,physical_ips,verified_at,created_by) values(${randomUUID()},1,'News','marketing','customer','["two","gone"]','[]','[]',now(),'test')`;
  const health = await platformHealth(sql, [
    { id: 'one', kind: 'smtp' },
    { id: 'two', kind: 'smtp' },
  ]);
  expect(health.engine).toMatchObject({ engine: 'rust', active: false });
  expect(health.mail).toMatchObject({ waiting: 1, failed_last_hour: 1 });
  expect(Number(health.mail!.oldest_seconds)).toBeGreaterThan(110);
  expect(health.transports).toMatchObject([
    { id: 'gone', state: 'missing', routes: ['News (revision 1)'] },
    { id: 'one', state: 'failing', last_error: 'Refused' },
    { id: 'two', state: 'idle', kind: 'smtp' },
  ]);
  expect(health.alerts).toMatchObject({ open: 1, latest: [{ organization: 'Acme' }] });
  expect((await platformHealth(sql, null)).transports[0]).toMatchObject({ state: 'unknown' });
});

const invite = {
  id: randomUUID(),
  email: 'ana@acme.test',
  role: 'owner',
  expires_at: new Date('2027-01-01T00:00:00Z'),
  accept_url: 'https://flare.example/invite?token=abc',
};
it('writes one plain invitation that names the organization and carries the link', () => {
  const raw = invitationMessage('Flare <hello@flare.example>', 'Événements 🎉 Acme', invite);
  const [head, body] = raw.toString().split('\r\n\r\n');
  expect(head).toContain('To: ana@acme.test');
  const subject = [...head!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)]
    .map((match) => Buffer.from(match[1]!, 'base64').toString())
    .join('');
  expect(subject).toBe('Your invitation to Événements 🎉 Acme on Flare');
  expect(Buffer.from(body!, 'base64').toString()).toContain(invite.accept_url);
});
it('reports when an invitation could not be emailed instead of failing', async () => {
  const send = vi.fn(async () => ({ ids: {}, accepted: [invite.email], rejected: [] }));
  const transport = { name: 'smtp', supportsRequiredTls: async () => false, send };
  expect(await emailInvite('Acme', invite, () => [transport])).toBe(false);
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv('FLARE_ACCOUNT_EMAIL_FROM', 'Flare <hello@flare.example>');
  expect(await emailInvite('Acme', invite, () => [transport])).toBe(true);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ from: 'hello@flare.example', to: ['ana@acme.test'] }),
  );
  send.mockRejectedValueOnce(new Error('refused'));
  expect(await emailInvite('Acme', invite, () => [transport])).toBe(false);
  expect(await emailInvite('Acme', invite, () => [{ ...transport, name: 'direct' }])).toBe(false);
});

import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectDatabase } from '@flare/db';
import type { Sql } from '@flare/db';
import { hashPassword, hashToken, verifyPassword } from '@flare/shared';

vi.mock('./context.js', () => ({ logger: { error: vi.fn() } }));
import { confirmPasswordReset, requestPasswordReset } from './password-reset.js';

const email = 'ana@acme.test';
const oldPassword = 'the-old-password';
const newPassword = 'the-new-password';
const send = vi.fn(async (mail: { raw: Buffer; to: string[] }) => ({
  ids: {},
  accepted: mail.to,
  rejected: [],
}));
const transports = () => [{ name: 'smtp', supportsRequiredTls: async () => false, send }];
let db: PGlite, server: PGLiteSocketServer, sql: Sql, userId: string;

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
  vi.stubEnv('FLARE_ACCOUNT_EMAIL_FROM', 'Flare <accounts@flare.example>');
  send.mockClear();
  await sql`truncate organizations,users cascade`;
  const [user] =
    await sql`insert into users(email,name,password_hash,mfa_secret,recovery_hashes) values(${email},'Ana',${await hashPassword(oldPassword)},'secret','["code"]') returning id`;
  userId = String(user!.id);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await sql?.end();
  await server?.stop();
  await db?.close();
});

async function requestToken() {
  await requestPasswordReset(sql, email, transports);
  const body = send.mock.lastCall![0].raw.toString().split('\r\n\r\n')[1]!;
  const text = Buffer.from(body, 'base64').toString();
  return text.match(/https:\/\/flare\.example\/reset\?token=(\S+)/)![1]!;
}
const passwordIs = async (password: string) => {
  const [user] = await sql`select password_hash from users where id=${userId}`;
  return verifyPassword(password, String(user!.password_hash));
};
const refused = { status: 400, message: 'This reset link is invalid or has expired' };

it('does nothing for an address without an account', async () => {
  await requestPasswordReset(sql, 'nobody@acme.test', transports);
  expect(send).not.toHaveBeenCalled();
  expect(await sql`select id from password_resets`).toHaveLength(0);
});

it('emails the token to its owner and stores only a hash that lasts one hour', async () => {
  const token = await requestToken();
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: [email] }));
  const rows =
    await sql`select *,extract(epoch from expires_at-created_at)::int as seconds from password_resets`;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    user_id: userId,
    token_hash: hashToken(token),
    used_at: null,
    seconds: 3600,
  });
  expect(JSON.stringify(rows)).not.toContain(token);
});

it('sets the password once, ends every session and leaves two-factor alone', async () => {
  const [other] =
    await sql`insert into users(email,name) values('bea@acme.test','Bea') returning id`;
  await sql`insert into sessions(user_id,expires_at) values(${userId},now()+interval '1 hour'),(${userId},now()+interval '1 hour'),(${other!.id},now()+interval '1 hour')`;
  for (const slug of ['acme', 'globex']) {
    const [org] =
      await sql`insert into organizations(name,slug) values(${slug},${slug}) returning id`;
    await sql`insert into memberships(org_id,user_id,role) values(${org!.id},${userId},'viewer')`;
  }
  const token = await requestToken();
  await confirmPasswordReset(sql, token, newPassword);
  expect(await passwordIs(newPassword)).toBe(true);
  expect(await passwordIs(oldPassword)).toBe(false);
  const open = await sql`select user_id from sessions where revoked_at is null`;
  expect(open.map((row) => row.user_id)).toEqual([other!.id]);
  const [user] = await sql`select mfa_secret,recovery_hashes from users where id=${userId}`;
  expect(user).toEqual({ mfa_secret: 'secret', recovery_hashes: ['code'] });
  const audit =
    await sql`select o.slug,a.actor_id,a.action,a.resource_id from audit_logs a join organizations o on o.id=a.org_id order by o.slug`;
  const entry = { actor_id: userId, action: 'member.password_reset', resource_id: userId };
  expect([...audit]).toEqual([
    { slug: 'acme', ...entry },
    { slug: 'globex', ...entry },
  ]);
  await expect(confirmPasswordReset(sql, token, 'a-third-password')).rejects.toMatchObject(refused);
  expect(await passwordIs(newPassword)).toBe(true);
});

it('refuses an expired link', async () => {
  const token = await requestToken();
  await sql`update password_resets set expires_at=now()-interval '1 second'`;
  await expect(confirmPasswordReset(sql, token, newPassword)).rejects.toMatchObject(refused);
  expect(await passwordIs(oldPassword)).toBe(true);
});

it('keeps only the latest link working', async () => {
  const first = await requestToken();
  const second = await requestToken();
  await expect(confirmPasswordReset(sql, first, newPassword)).rejects.toMatchObject(refused);
  await confirmPasswordReset(sql, second, newPassword);
  expect(await passwordIs(newPassword)).toBe(true);
});

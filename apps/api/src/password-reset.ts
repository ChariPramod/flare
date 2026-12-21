import { randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { Sql } from '@flare/db';
import type { TransportAdapter } from '@flare/mail';
import { hashPassword, hashToken } from '@flare/shared';
import { sendAccountEmail } from './account-email.js';
import { logger } from './context.js';

export async function requestPasswordReset(
  db: Sql,
  email: string,
  transports?: () => TransportAdapter[],
) {
  const token = randomBytes(32).toString('base64url');
  const reset = await db.begin(async (tx) => {
    const [user] = await tx`select id from users where email=${email} for update`;
    if (!user) return undefined;
    await tx`delete from password_resets where user_id=${user.id}`;
    const [created] =
      await tx`insert into password_resets(user_id,token_hash,expires_at) values(${user.id},${hashToken(token)},now()+interval '1 hour') returning id`;
    return created;
  });
  if (!reset) return;
  const id = String(reset.id);
  const sent = await sendAccountEmail(
    {
      id,
      to: email,
      subject: 'Reset your Flare password',
      lines: [
        'Someone asked to reset the password of your Flare account.',
        '',
        'Open this link to choose a new password:',
        `${process.env.WEB_ORIGIN}/reset?token=${token}`,
        '',
        'The link works once and stops working after one hour.',
        'If you did not ask for this, you can ignore this email. Your password stays the same.',
      ],
    },
    transports,
  );
  if (!sent) logger.error({ resetId: id }, 'Password reset email was not sent');
}

export async function confirmPasswordReset(db: Sql, token: string, password: string) {
  const tokenHash = hashToken(token);
  const passwordHash = await hashPassword(password);
  await db.begin(async (tx) => {
    const [user] =
      await tx`select id from users where id=(select user_id from password_resets where token_hash=${tokenHash}) for update`;
    const [reset] =
      await tx`select id from password_resets where token_hash=${tokenHash} and used_at is null and expires_at>now() for update`;
    if (!user || !reset) throw new BadRequestException('This reset link is invalid or has expired');
    await tx`update users set password_hash=${passwordHash} where id=${user.id}`;
    await tx`update password_resets set used_at=now() where id=${reset.id}`;
    await tx`update sessions set revoked_at=now() where user_id=${user.id} and revoked_at is null`;
    await tx`insert into audit_logs(org_id,actor_id,action,resource_id) select org_id,user_id::text,'member.password_reset',user_id::text from memberships where user_id=${user.id}`;
  });
}

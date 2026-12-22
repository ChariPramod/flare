import { randomBytes } from 'node:crypto';
import type { Transaction } from '@flare/db';
import { hashToken } from '@flare/shared';
import type { TransportAdapter } from '@flare/mail';
import { accountMessage, sendAccountEmail } from './account-email.js';
import type { AccountEmail } from './account-email.js';

export interface Invite {
  id: string;
  email: string;
  role: string;
  expires_at: Date;
  accept_url: string;
}

export async function createInvite(
  tx: Transaction,
  orgId: string,
  email: string,
  role: 'owner' | 'admin' | 'developer' | 'viewer',
): Promise<Invite> {
  const token = randomBytes(32).toString('base64url');
  const [invite] =
    await tx`insert into invites(org_id,email,role,token_hash,expires_at) values(${orgId},${email},${role},${hashToken(token)},now()+interval '7 days') returning id,email,role,expires_at`;
  return {
    ...(invite as Omit<Invite, 'accept_url'>),
    accept_url: `${process.env.WEB_ORIGIN}/invite?token=${token}`,
  };
}

const invitationEmail = (organization: string, invite: Invite): AccountEmail => ({
  id: invite.id,
  to: invite.email,
  subject: `Your invitation to ${organization} on Flare`,
  lines: [
    `You are invited to manage ${organization} on Flare.`,
    '',
    'Open this link to set your password and sign in:',
    invite.accept_url,
    '',
    `The link works once and stops working on ${invite.expires_at.toUTCString()}.`,
    'If you did not expect this email, you can ignore it.',
  ],
});

export const invitationMessage = (from: string, organization: string, invite: Invite) =>
  accountMessage(from, invitationEmail(organization, invite));

export const emailInvite = (
  organization: string,
  invite: Invite,
  transports?: () => TransportAdapter[],
) => sendAccountEmail(invitationEmail(organization, invite), transports);

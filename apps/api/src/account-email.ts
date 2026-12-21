import { address, configuredTransports } from '@flare/mail';
import type { TransportAdapter } from '@flare/mail';
import { logger } from './context.js';

export interface AccountEmail {
  id: string;
  to: string;
  subject: string;
  lines: string[];
}

const base64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');
const encodedWords = (value: string) =>
  (value.match(/.{1,10}/gsu) ?? []).map((part) => `=?UTF-8?B?${base64(part)}?=`).join('\r\n ');

export function accountMessage(from: string, email: AccountEmail) {
  return Buffer.from(
    [
      `From: ${from}`,
      `To: ${email.to}`,
      `Subject: ${encodedWords(email.subject)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${email.id}@${address(from).split('@')[1]}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      'Auto-Submitted: auto-generated',
      '',
      ...(base64([...email.lines, ''].join('\r\n')).match(/.{1,76}/g) ?? []),
      '',
    ].join('\r\n'),
  );
}

export async function sendAccountEmail(
  email: AccountEmail,
  transports: () => TransportAdapter[] = configuredTransports,
): Promise<boolean> {
  const from = process.env.FLARE_ACCOUNT_EMAIL_FROM;
  if (!from) return false;
  try {
    const transport = transports().find((item) => item.name !== 'direct');
    if (!transport) return false;
    const result = await transport.send({
      raw: accountMessage(from, email),
      from: address(from),
      to: [email.to],
      requireTls: false,
    });
    return result.accepted.includes(email.to);
  } catch (error) {
    logger.error(
      { emailId: email.id, reason: error instanceof Error ? error.message : 'unknown' },
      'Account email was not sent',
    );
    return false;
  }
}

import assert from 'node:assert/strict';
import { domain, key, mail, submission, unique } from './stack.mjs';
import { smtp } from './smtp.mjs';

export default async function anAppSendsOverSmtpWithItsApiKey() {
  const subject = `Over SMTP ${unique}`;
  const mailing = {
    from: `hello@${domain}`,
    to: 'ann@example.net',
    user: 'resend',
    message: `From: hello@${domain}\nTo: ann@example.net\nSubject: ${subject}\n\nHello\n`,
  };
  const refused = await smtp(submission, { ...mailing, password: 'fl_wrong' });
  assert.match(refused.at(-1), /^535/);
  const taken = await smtp(submission, { ...mailing, password: key });
  assert.match(taken.at(-1), /^250/);
  await mail(`subject:"${subject}"`);
}

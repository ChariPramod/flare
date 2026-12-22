import assert from 'node:assert/strict';
import { domain, get, inbound, request, unique, until } from './stack.mjs';
import { smtp } from './smtp.mjs';

export default async function mailForTheDomainIsReceivedOverSmtp() {
  const subject = `A question ${unique}`;
  const mailing = {
    from: 'ann@example.net',
    to: `support@${domain}`,
    message: [
      'From: Ann <ann@example.net>',
      `To: support@${domain}`,
      `Subject: ${subject}`,
      `Message-ID: <${unique}@example.net>`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=edge',
      '',
      '--edge',
      'Content-Type: text/plain',
      '',
      'Where is my order?',
      '--edge',
      'Content-Type: text/csv; name=orders.csv',
      'Content-Disposition: attachment; filename=orders.csv',
      '',
      'order,total',
      '--edge--',
    ].join('\n'),
  };
  const elsewhere = await smtp(inbound, { ...mailing, to: 'someone@example.com' });
  assert.match(elsewhere.at(-1), /^5/, 'mail for other domains is refused');
  for (const reply of [await smtp(inbound, mailing), await smtp(inbound, mailing)])
    assert.match(reply.at(-1), /^250/);

  const { id } = await until('the received email', async () => {
    const { data } = await get('/emails/receiving');
    return data.find((email) => email.subject === subject);
  });
  const { data } = await get('/emails/receiving');
  assert.equal(data.filter((email) => email.subject === subject).length, 1, 'a repeat is dropped');
  const email = await get(`/emails/receiving/${id}`);
  assert.match(email.text, /Where is my order\?/);
  assert.equal(email.attachments[0].filename, 'orders.csv');
  const raw = await request('GET', email.raw.download_url, { token: null });
  assert.match(String(raw.data), new RegExp(`Subject: ${subject}`));
}

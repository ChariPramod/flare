import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  api,
  fixtures,
  get,
  mail,
  mailpit,
  post,
  put,
  request,
  sender,
  unique,
  until,
} from './stack.mjs';

function signed({ headers, body }, secret) {
  const id = headers['svix-id'];
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const content = `${id}.${headers['svix-timestamp']}.${body}`;
  const expected = `v1,${createHmac('sha256', key).update(content).digest('base64')}`;
  assert.ok(headers['svix-signature'].split(' ').includes(expected), 'the signature is right');
  return { id, ...JSON.parse(body) };
}

export default async function anEmailIsSentOnceTrackedAndReportedByWebhook() {
  await put(`${fixtures}/hooks`, { refusals: 2 });
  const webhook = await post('/webhooks', {
    endpoint: `${fixtures}/hook`,
    events: ['email.sent', 'email.opened', 'email.clicked'],
  });
  const subject = `Welcome ${unique}`;
  const body = {
    from: sender,
    to: 'ann@example.net',
    subject,
    html: '<p>Hello</p><p><a href="https://example.com/start?a=1">Start</a></p>',
  };
  const headers = { 'idempotency-key': `welcome-${unique}` };
  const answers = await Promise.all([1, 2, 3].map(() => post('/emails', body, { headers })));
  const [{ id }] = answers;
  assert.ok(
    answers.every((answer) => answer.id === id),
    'one key makes one email',
  );
  await post('/emails', { ...body, subject: 'Other' }, { headers, expect: 409 });
  await request('POST', '/emails', { body, token: 'fl_wrong', expect: 401 });

  const [message] = await mail(`subject:"${subject}"`);
  const raw = await get(`${mailpit}/api/v1/message/${message.ID}/raw`);
  assert.match(raw, /^DKIM-Signature:/m);
  const [, link] = message.HTML.match(/href="([^"]*\/t\/[^"]+)"/);
  const [, pixel] = message.HTML.match(/src="([^"]*\/t\/[^"]+)"/);
  assert.ok(link.startsWith(api) && pixel.startsWith(api));
  const opened = await request('GET', pixel, { token: null });
  assert.match(opened.headers.get('content-type'), /^image\//);
  const clicked = await request('GET', link, { token: null, expect: [302, 303, 307] });
  assert.equal(clicked.headers.get('location'), 'https://example.com/start?a=1');

  const events = await until('three webhook events', async () => {
    const hooks = await get(`${fixtures}/hooks`);
    const taken = hooks.filter(({ refused }) => !refused);
    return taken.length >= 3 && { all: hooks, taken };
  });
  assert.equal(events.all.filter(({ refused }) => refused).length, 2, 'two calls were refused');
  const reported = events.taken.map((hook) => signed(hook, webhook.signing_secret));
  assert.equal(new Set(reported.map((event) => event.id)).size, 3, 'each event arrives once');
  assert.deepEqual(reported.map(({ type }) => type).sort(), [
    'email.clicked',
    'email.opened',
    'email.sent',
  ]);
  assert.ok(reported.every(({ data }) => data.email_id === id));
  const { data } = await get(`/emails/${id}/timeline`);
  assert.equal(data[0].type, 'email.queued');
  await request('DELETE', `/webhooks/${webhook.id}`);
}

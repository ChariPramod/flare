import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  api,
  authenticator,
  domain,
  get,
  inbound,
  invite,
  kill,
  operator,
  post,
  sender,
  signIn,
  sql,
  start,
  unique,
  until,
  web,
} from './stack.mjs';
import { smtp } from './smtp.mjs';

const { env } = process;
const attachmentBytes = 5 * 1024 * 1024;

async function receive(subject, to, parts) {
  const message = [
    'From: incoming@example.net',
    `To: visible@${domain}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=edge',
    '',
    ...parts.flatMap((part) => ['--edge', ...part]),
    '--edge--',
  ].join('\n');
  await smtp(inbound, { from: 'incoming@example.net', to, message });
  const { id } = await until(subject, async () =>
    (await get('/emails/receiving')).data.find((email) => email.subject === subject),
  );
  return get(`/emails/receiving/${id}`);
}

async function platformOperator() {
  const email = `operator-${unique}@example.com`;
  const password = randomBytes(24).toString('base64url');
  const person = await invite(await signIn(), email, password);
  const { secret } = await post('/v1/auth/mfa/setup', { password }, person);
  const { recovery_codes: recoveryCodes } = await post(
    '/v1/auth/mfa/enable',
    { code: authenticator(secret) },
    person,
  );
  const id = sql(
    `delete from memberships where user_id = (select id from users where email = '${email}') returning user_id`,
  );
  const orgId = sql(
    `with o as (insert into organizations(name, slug) values ('Operator review ${unique}', 'operator-review-${unique}') returning id),
     e as (insert into environments(org_id, name) select id, unnest(array['Development', 'Production']) from o)
     select id from o`,
  );
  operator(id);
  kill();
  await start();
  return { id, email, password, secret, recoveryCodes, orgId };
}

const plain = ['Content-Type: text/html; charset=utf-8', ''];
const small = await receive(`Safe incoming ${unique}`, `hidden@${domain}`, [
  [
    ...plain,
    '<p>Safe incoming body</p><img src="https://remote.invalid/x"><script>alert(1)</script>',
  ],
]);
const line = 'x'.repeat(900);
const large = await receive(`Large incoming ${unique}`, `large@${domain}`, [
  [...plain, `<p>Large transfer fixture</p>${`<p>${line}</p>\n`.repeat(5600)}`],
  [
    'Content-Type: application/octet-stream; name=large-fixture.bin',
    'Content-Disposition: attachment; filename=large-fixture.bin',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.alloc(attachmentBytes, 0x71)
      .toString('base64')
      .match(/.{1,76}/g)
      .join('\n'),
  ],
]);
const raw = Buffer.from(await (await fetch(large.raw.download_url)).arrayBuffer());

execFileSync('pnpm', ['test:e2e:live', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...env,
    PLAYWRIGHT_NO_COPY_PROMPT: '1',
    E2E_ACCEPTANCE: 'true',
    E2E_BASE_URL: web,
    E2E_API_URL: api,
    E2E_EMAIL: env.SEED_OWNER_EMAIL,
    E2E_PASSWORD: env.SEED_OWNER_PASSWORD,
    E2E_FROM: sender.match(/<(.+)>/)[1],
    E2E_TO: 'ann@example.net',
    E2E_INBOUND_ID: small.id,
    E2E_LARGE_INBOUND_ID: large.id,
    E2E_LARGE_SUBJECT: large.subject,
    E2E_LARGE_ATTACHMENT_ID: large.attachments[0].id,
    E2E_LARGE_RAW_BYTES: String(raw.length),
    E2E_LARGE_RAW_SHA256: createHash('sha256').update(raw).digest('hex'),
    E2E_OPERATOR: JSON.stringify(await platformOperator()),
  },
});

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  authenticator,
  get,
  invite,
  post,
  request,
  session,
  signIn,
  sql,
  unique,
} from './stack.mjs';

export default async function peopleJoinSignInAndUseTwoFactor() {
  const owner = await signIn();
  const email = `mfa-${unique}@example.com`;
  const password = randomBytes(24).toString('base64url');
  const person = await invite(owner, email, password);
  const older = await signIn(email, password);
  const login = (code, expect) =>
    request('POST', '/v1/auth/login', { body: { email, password, code }, token: null, expect });

  await post('/v1/auth/mfa/setup', { password: 'not the password' }, { ...person, expect: 401 });
  const { secret } = await post('/v1/auth/mfa/setup', { password }, person);
  const enrolled = { code: authenticator(secret) };
  const { recovery_codes: recovery } = await post('/v1/auth/mfa/enable', enrolled, person);
  assert.equal(new Set(recovery).size, 10);
  await get('/v1/auth/me', { ...older, expect: [401, 403] });
  await login(undefined, 401);
  await login(enrolled.code, 401);

  for (const code of [authenticator(secret, 1), recovery[0]]) {
    const attempts = await Promise.all([login(code, [201, 401]), login(code, [201, 401])]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 401], 'a code works once');
  }
  const stored = sql(`select mfa_secret from users where email = '${email}'`);
  assert.ok(stored.startsWith('v1.') && !stored.includes(secret), 'the secret is encrypted');

  const again = session((await login(recovery[1], 201)).data);
  await post('/v1/auth/logout', {}, again);
  await get('/v1/auth/me', { ...again, expect: [401, 403] });
  await post('/v1/auth/mfa/disable', { password, code: recovery[2] }, person);
  await login(undefined, 201);
}

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  fixtures,
  get,
  invite,
  post,
  put,
  request,
  session,
  signIn,
  sql,
  unique,
  web,
} from './stack.mjs';

const plain = { token: null };

async function signInWith(person) {
  await put(`${fixtures}/person`, person);
  const started = await request('GET', '/v1/auth/oidc', { ...plain, expect: 302 });
  const cookie = started.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly.*SameSite=Lax/);
  const provider = started.headers.get('location');
  const agreed = await request('GET', provider, { ...plain, expect: 302 });
  return { callback: agreed.headers.get('location'), cookie: cookie.split(';')[0] };
}

const finish = ({ callback, cookie }, expect) =>
  request('GET', callback, { ...plain, headers: { cookie }, expect });

const exchange = (code, expect) =>
  request('POST', '/v1/auth/exchange', { ...plain, body: { code }, expect });

export default async function invitedPeopleSignInWithTheIdentityProvider() {
  const email = `sso-${unique}@example.com`;
  await invite(await signIn(), email, randomBytes(24).toString('base64url'));
  const count = () =>
    sql(
      `select count(*) from sessions s join users u on u.id = s.user_id where email = '${email}'`,
    );
  const before = count();
  for (const mode of ['signature', 'nonce', 'issuer', 'audience', 'expired', 'unverified']) {
    const flow = await signInWith({ email, mode });
    await finish(flow, 401);
    await finish(flow, 401);
  }
  await finish(await signInWith({ email: `stranger-${unique}@example.com` }), 403);
  assert.equal(count(), before, 'a refused sign-in creates no session');

  const flow = await signInWith({ email });
  await finish({ ...flow, cookie: 'flare_oidc_state=other' }, 401);
  const back = new URL((await finish(flow, 302)).headers.get('location'));
  assert.equal(`${back.origin}${back.pathname}`, `${web}/login`);
  const code = back.searchParams.get('code');
  const both = await Promise.all([exchange(code, [201, 401]), exchange(code, [201, 401])]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [201, 401], 'a code works once');
  const person = session(both.find(({ status }) => status === 201).data);
  assert.equal((await get('/v1/auth/me', person)).user.email, email);
  await post('/v1/auth/logout', {}, person);
}

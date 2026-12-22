import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const { env } = process;
export const api = env.ACCEPTANCE_API ?? 'http://localhost:4000';
export const web = env.ACCEPTANCE_WEB ?? 'http://localhost:3000';
export const mailpit = env.ACCEPTANCE_MAILPIT ?? 'http://localhost:8025';
export const fixtures = env.ACCEPTANCE_FIXTURES ?? 'http://localhost:4100';
export const inbound = Number(env.ACCEPTANCE_INBOUND ?? 2525);
export const submission = Number(env.ACCEPTANCE_SUBMISSION ?? 2587);
export const key = env.SEED_API_KEY;
export const domain = 'acceptance.test';
export const sender = `Acceptance <hello@${domain}>`;
export const unique = Date.now().toString(36);

function stack(command, { database = '', input } = {}) {
  return execSync(`${env.ACCEPTANCE_STACK} ${command}`, {
    input,
    encoding: 'utf8',
    env: { ...env, ACCEPTANCE_DATABASE: database },
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
  }).trim();
}

export const sql = (statement, database) => stack('psql', { database, input: statement });
export const dump = () => stack('dump');
export const flareServer = (command, database) => stack(`cli ${command}`, { database });
export const kill = () => stack('kill');
export const operator = (id) => stack(`operator ${id}`);

export async function start(database) {
  stack('start', { database });
  await ready();
}

export async function until(what, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await sleep(250);
  }
  assert.fail(`Waited ${seconds} s for ${what}`);
}

export const ready = () =>
  until(
    'the server',
    () =>
      fetch(`${api}/readyz`).then(
        (response) => response.ok,
        () => false,
      ),
    120,
  );

export async function request(method, url, { body, headers, token = key, expect } = {}) {
  const response = await fetch(url.startsWith('http') ? url : `${api}${url}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(typeof body === 'object' && !(body instanceof FormData)
        ? { 'content-type': 'application/json' }
        : {}),
      ...headers,
    },
    body: typeof body === 'object' && !(body instanceof FormData) ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  const wanted = [expect ?? [200, 201, 202]].flat();
  assert.ok(
    wanted.includes(response.status),
    `${method} ${url.split('?')[0]} answered ${response.status}, not ${wanted.join(' or ')}: ${text.slice(0, 300)}`,
  );
  let data = text;
  if (response.headers.get('content-type')?.includes('json')) data = JSON.parse(text);
  return { status: response.status, headers: response.headers, data };
}

const call = (method) => async (url, body, options) =>
  (await request(method, url, { body, ...options })).data;
export const get = (url, options) => call('GET')(url, undefined, options);
export const post = call('POST');
export const put = call('PUT');
export const patch = call('PATCH');

export async function signIn(email = env.SEED_OWNER_EMAIL, password = env.SEED_OWNER_PASSWORD) {
  return session(await post('/v1/auth/login', { email, password }, { token: null }));
}

export function session({ token, organizations: [organization] }) {
  const environment = organization.environments.find(({ name }) => name === 'Development');
  return {
    token,
    headers: { 'x-org-id': organization.id, 'x-environment-id': environment.id },
  };
}

export async function invite(owner, email, password, role = 'developer') {
  const invitation = await post('/v1/team/invites', { email, role }, owner);
  const token = new URL(invitation.accept_url).searchParams.get('token');
  const accepted = { token, name: 'Acceptance person', password };
  return session(await post('/v1/auth/accept-invite', accepted, { token: null }));
}

export function authenticator(secret, step = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret]
    .map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, '0'))
    .join('');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + step));
  const bytes = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const hash = createHmac('sha1', bytes).update(counter).digest();
  const value = hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff;
  return String(value % 1000000).padStart(6, '0');
}

export async function mail(query, count = 1, seconds = 20) {
  const search = `${mailpit}/api/v1/search?limit=1000&query=${encodeURIComponent(query)}`;
  const read = async () => (await get(search, { token: null })).messages;
  await until(
    `${count} messages in Mailpit for ${query}`,
    async () => (await read()).length >= count,
    seconds,
  );
  const messages = await read();
  assert.equal(messages.length, count, `Mailpit holds ${messages.length} messages for ${query}`);
  return Promise.all(
    messages.map(({ ID }) => get(`${mailpit}/api/v1/message/${ID}`, { token: null })),
  );
}

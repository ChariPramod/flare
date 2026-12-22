import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { serveDns } from './dns.mjs';

const [port, dnsPort] = process.argv.slice(2).map(Number);
const issuer = `http://localhost:${port}`;
const client = 'flare-acceptance';
const known = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const grants = new Map();
let records = [];
let hooks = [];
let refusals = 0;
let person = {};

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function identity({ mode, email, nonce }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: mode === 'issuer' ? `${issuer}/other` : issuer,
    aud: mode === 'audience' ? 'another-client' : client,
    sub: email,
    nonce: mode === 'nonce' ? 'another-nonce' : nonce,
    email,
    email_verified: mode !== 'unverified',
    iat: now,
    exp: mode === 'expired' ? now - 600 : now + 300,
  };
  const body = `${encode({ alg: 'RS256', kid: 'acceptance' })}.${encode(claims)}`;
  const { privateKey } = mode === 'signature' ? stranger : known;
  return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
}

async function read(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

const routes = {
  'GET /health': () => ({ ok: true }),
  'PUT /dns': (url, body) => {
    records = JSON.parse(body);
    return { records: records.length };
  },
  'POST /hook': (url, body, request) => {
    hooks.push({ headers: request.headers, body, refused: refusals > 0 });
    if (refusals === 0) return { ok: true };
    refusals -= 1;
    return [503, { error: 'busy' }];
  },
  'GET /hooks': () => hooks,
  'PUT /hooks': (url, body) => {
    hooks = [];
    ({ refusals } = JSON.parse(body));
    return { refusals };
  },
  'PUT /person': (url, body) => {
    person = JSON.parse(body);
    return { ok: true };
  },
  'GET /.well-known/openid-configuration': () => ({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
  }),
  'GET /jwks': () => ({
    keys: [
      { ...known.publicKey.export({ format: 'jwk' }), kid: 'acceptance', alg: 'RS256', use: 'sig' },
    ],
  }),
  'GET /authorize': (url) => {
    const asked = url.searchParams;
    const code = randomUUID();
    grants.set(code, {
      ...person,
      nonce: asked.get('nonce'),
      challenge: asked.get('code_challenge'),
    });
    const back = new URL(asked.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', asked.get('state'));
    return [302, {}, { location: back.href }];
  },
  'POST /token': (url, body) => {
    const form = new URLSearchParams(body);
    const grant = grants.get(form.get('code'));
    grants.delete(form.get('code'));
    const proof = createHash('sha256').update(form.get('code_verifier') ?? '');
    if (!grant || grant.challenge !== proof.digest('base64url'))
      return [400, { error: 'invalid_grant' }];
    return { token_type: 'Bearer', access_token: randomUUID(), id_token: identity(grant) };
  },
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, issuer);
  const route = routes[`${request.method} ${url.pathname}`];
  const answer = route ? route(url, await read(request), request) : [404, { error: 'not found' }];
  const [status, body, headers] =
    Array.isArray(answer) && Number.isInteger(answer[0]) ? answer : [200, answer];
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
});
serveDns(dnsPort, () => records);
server.listen(port, '0.0.0.0', () => console.log(`Fixtures listen on ${port}, DNS on ${dnsPort}`));

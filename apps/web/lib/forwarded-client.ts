import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export type ForwardedRequest = {
  method: string;
  target: string;
  body?: string | Uint8Array;
  headers: Readonly<Record<string, string | undefined>>;
};

const boundHeaders = {
  authorization: 8192,
  'x-org-id': 128,
  'x-environment-id': 128,
  'idempotency-key': 256,
  'content-type': 256,
  traceparent: 128,
  'x-flare-inbox-authorization': 8192,
};

const invalid = () => new Error('Invalid dashboard forwarding proof');

function key(secret: string) {
  const bytes = Buffer.from(secret.slice(4), 'base64');
  if (bytes.length !== 32 || secret !== `fdp_${bytes.toString('base64')}`)
    throw new Error('Dashboard proxy secret must use fdp_ and encode 32 random bytes');
  return bytes;
}

export function validateDashboardProxySecret(secret: string): void {
  key(secret);
}

function boundValues(headers: ForwardedRequest['headers']) {
  const given = new Map<string, string>();
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (name.startsWith('x-flare-proxy-')) throw invalid();
    if (!Object.hasOwn(boundHeaders, name) || value === undefined) continue;
    if (
      typeof value !== 'string' ||
      given.has(name) ||
      /[^\x20-\x7e]/.test(value) ||
      value.trim() !== value
    )
      throw invalid();
    given.set(name, value);
  }
  return Object.entries(boundHeaders).map(([name, longest]) => {
    const value = given.get(name) ?? '';
    if (value.length > longest) throw invalid();
    return value;
  });
}

function checkRequest({ method, target, body }: ForwardedRequest) {
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)) throw invalid();
  if (body?.length && /^(GET|HEAD|OPTIONS)$/.test(method)) throw invalid();
  if (
    !/^\/(?!\/)[^#\\]*$/.test(target) ||
    /%(?![0-9a-f]{2})/i.test(target) ||
    Buffer.byteLength(target) > 8192
  )
    throw invalid();
  const url = new URL(target, 'https://dashboard-forwarding.invalid');
  if (`${url.pathname}${url.search}` !== target) throw invalid();
}

export function signDashboardForwarding(
  secret: string,
  request: ForwardedRequest,
  clientIp: string,
  options: { now?: number; nonce?: string } = {},
): Record<string, string> {
  const secretKey = key(secret);
  checkRequest(request);
  if (!isIP(clientIp) || clientIp.includes('%')) throw invalid();
  const timestamp = Math.floor((options.now ?? Date.now()) / 1000);
  const nonce = options.nonce ?? randomBytes(16).toString('hex');
  const body = Buffer.from(request.body ?? '');
  const message = JSON.stringify([
    'flare-dashboard-forwarding',
    1,
    request.method,
    request.target,
    body.length,
    createHash('sha256').update(body).digest('hex'),
    ...boundValues(request.headers),
    clientIp,
    timestamp,
    nonce,
  ]);
  return {
    'x-flare-proxy-version': '1',
    'x-flare-proxy-timestamp': String(timestamp),
    'x-flare-proxy-nonce': nonce,
    'x-flare-proxy-client-ip': clientIp,
    'x-flare-proxy-signature': createHmac('sha256', secretKey).update(message).digest('base64url'),
  };
}

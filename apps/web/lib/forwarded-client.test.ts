import { describe, expect, it } from 'vitest';
import { signDashboardForwarding, validateDashboardProxySecret } from './forwarded-client';
import type { ForwardedRequest } from './forwarded-client';
import { verifyDashboardForwarding } from './forwarded-client.verify';

const secret = `fdp_${Buffer.alloc(32, 7).toString('base64')}`;
const clientIp = '2001:db8::25';
const proof = { now: 1_800_000_000_000, nonce: '0123456789abcdef0123456789abcdef' };
const request = (): ForwardedRequest => ({
  method: 'POST',
  target: '/v1/email?cursor=a%2Fb&limit=20',
  body: '{ "subject": "Bonjour 🌅" }',
  headers: {
    authorization: 'Bearer session-fixture',
    'x-org-id': 'org-fixture',
    'x-environment-id': 'env-fixture',
    'idempotency-key': 'submission-fixture',
    'content-type': 'application/json',
    traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
    'x-flare-inbox-authorization': 'Bearer inbox-fixture',
  },
});
const sign = (change: Partial<ForwardedRequest> = {}, ip = clientIp) =>
  signDashboardForwarding(secret, { ...request(), ...change }, ip, proof);
const signature = (change: Partial<ForwardedRequest>) => sign(change)['x-flare-proxy-signature'];

describe('dashboard forwarding proof', () => {
  it('matches the proof that crates/flare-identity/src/forwarding.rs accepts', () => {
    expect(sign()).toEqual({
      'x-flare-proxy-version': '1',
      'x-flare-proxy-timestamp': '1800000000',
      'x-flare-proxy-nonce': proof.nonce,
      'x-flare-proxy-client-ip': clientIp,
      'x-flare-proxy-signature': 'u183rV61C5EXk3jzNzIwXssT02tAlsQ6ihFPG8b4J7M',
    });
  });

  it('signs the exact bytes of an upload', () => {
    const body = new TextEncoder().encode(String(request().body));
    expect(signature({ body })).toBe(signature({}));
    const bytes = new Uint8Array([0, 128, 255]);
    expect(signature({ body: bytes })).not.toBe(
      signature({ body: new TextDecoder().decode(bytes) }),
    );
  });

  it('uses a new nonce for every request', () => {
    const nonces = [1, 2].map(
      () => signDashboardForwarding(secret, request(), clientIp)['x-flare-proxy-nonce'],
    );
    expect(nonces[0]).toMatch(/^[a-f0-9]{32}$/);
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it.each(Object.keys(request().headers))('binds the %s header in any case', (name) => {
    const { [name]: value, ...others } = request().headers;
    expect(signature({ headers: { ...others, [name]: 'tampered' } })).not.toBe(signature({}));
    expect(signature({ headers: { ...others, [name.toUpperCase()]: value } })).toBe(signature({}));
  });

  it.each([
    { method: 'PUT' },
    { target: '/v1/email?limit=20&cursor=a%2Fb' },
    { target: '/v1/email?cursor=a%2fb&limit=20' },
    { body: '{"subject":"Bonjour 🌅"}' },
  ])('binds the method, exact target and original body: %j', (change) => {
    expect(signature(change)).not.toBe(signature({}));
  });

  it.each([
    { authorization: ['Bearer one', 'Bearer two'] as unknown as string },
    { Authorization: 'Bearer second' },
    { authorization: 'Bearer fixture\nsecond' },
    { authorization: ' Bearer padded' },
    { authorization: 'Bearer naïve' },
    { authorization: 'a'.repeat(8193) },
    { 'X-Flare-Proxy-Future': 'unrecognized' },
  ])('refuses an unsafe header: %j', (headers) => {
    expect(() => sign({ headers: { ...request().headers, ...headers } })).toThrow();
  });

  it.each(['127.0.0.1,192.0.2.1', ' 192.0.2.1', 'fe80::1%en0', 'not-an-address'])(
    'refuses what is not one address: %s',
    (ip) => {
      expect(() => sign({}, ip)).toThrow();
    },
  );

  it.each([
    'https://api.test/v1/email',
    '//api.test/v1/email',
    '/a/../email',
    '/v1/email#hash',
    '/x%zz',
    '/x\\y',
    '/x y',
    '/x\ny',
    `/${'x'.repeat(8192)}`,
  ])('refuses an ambiguous target %s', (target) => {
    expect(() => sign({ target })).toThrow();
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('requires an empty %s body', (method) => {
    expect(() => sign({ method })).toThrow();
    expect(() => sign({ method, body: '' })).not.toThrow();
  });

  it('refuses an unknown method', () => {
    expect(() => sign({ method: 'post' })).toThrow();
  });

  it('requires a dedicated canonically encoded 32-byte key', () => {
    expect(() => validateDashboardProxySecret(secret)).not.toThrow();
    for (const value of [
      '',
      'session-secret',
      secret.slice(4),
      `${secret}\n`,
      `fdp_${Buffer.alloc(31).toString('base64')}`,
    ])
      expect(() => validateDashboardProxySecret(value)).toThrow();
  });
});

describe('the check other tests use', () => {
  const signed = { ...request(), headers: { ...request().headers, ...sign() } };

  it('names the address of a sound proof', () => {
    expect(verifyDashboardForwarding(secret, signed)).toEqual({ clientIp });
  });

  it.each([
    'x-flare-proxy-version',
    'x-flare-proxy-timestamp',
    'x-flare-proxy-nonce',
    'x-flare-proxy-client-ip',
    'x-flare-proxy-signature',
  ])('refuses a missing or altered %s', (name) => {
    for (const value of [undefined, '192.0.2.1']) {
      const headers = { ...signed.headers, [name]: value };
      expect(() => verifyDashboardForwarding(secret, { ...signed, headers })).toThrow();
    }
  });

  it('refuses another body or key', () => {
    expect(() => verifyDashboardForwarding(secret, { ...signed, body: 'other' })).toThrow();
    const other = `fdp_${Buffer.alloc(32, 8).toString('base64')}`;
    expect(() => verifyDashboardForwarding(other, signed)).toThrow();
  });
});

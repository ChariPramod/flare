import { signDashboardForwarding } from './forwarded-client';
import type { ForwardedRequest } from './forwarded-client';

export function verifyDashboardForwarding(secret: string, request: ForwardedRequest) {
  const proof: Record<string, string> = {};
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers))
    if (name.toLowerCase().startsWith('x-flare-proxy-')) proof[name.toLowerCase()] = value ?? '';
    else headers[name] = value;
  const clientIp = proof['x-flare-proxy-client-ip'] ?? '';
  const expected = signDashboardForwarding(secret, { ...request, headers }, clientIp, {
    now: Number(proof['x-flare-proxy-timestamp']) * 1000,
    nonce: proof['x-flare-proxy-nonce'] ?? '',
  });
  const names = Object.keys(expected);
  if (
    names.length !== Object.keys(proof).length ||
    names.some((name) => proof[name] !== expected[name])
  )
    throw new Error('Invalid dashboard forwarding proof');
  return { clientIp };
}

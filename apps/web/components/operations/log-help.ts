import { hrefOf } from '../../lib/connections';

export type LogHelp = { reason?: string; fix: string; link?: { label: string; href: string } };
type Known = Omit<LogHelp, 'reason'>;

const domains = { label: 'Open Domains', href: '/domains' };
const known: Record<string, Known> = {
  domain_unverified: {
    fix: 'Flare sends only from a domain that you have proved is yours. Add it, publish its DNS records and verify it. To try your code before that, switch the delivery mode to Capture: the test inbox then keeps every email and none goes out.',
    link: domains,
  },
  restricted_api_key: {
    fix: 'The key works, but it has too few rights for this request, or it belongs to another domain. Use a key that fits, or make one.',
    link: { label: 'Open API keys', href: '/api-keys' },
  },
  invalid_permission: {
    fix: 'The key or the person has too few rights for this request. Use a key that fits, or ask an owner.',
    link: { label: 'Open API keys', href: '/api-keys' },
  },
  ip_not_allowed: {
    fix: 'The key only works from the addresses on its own list. Add the address your code calls from.',
    link: { label: 'Open API keys', href: '/api-keys' },
  },
  rate_limit_exceeded: {
    fix: 'Your code called too often in one second. Wait for the seconds in the Retry-After header, then try again. For many emails, send up to 100 in one request to POST /emails/batch.',
  },
  daily_quota_exceeded: {
    fix: 'The allowance counts every recipient of the last 24 hours, so it frees up hour by hour.',
    link: { label: 'See the allowance', href: '/overview' },
  },
  sending_not_approved: {
    fix: 'The people who run this Flare server have to allow sending for your organization. Until then, switch the delivery mode to Capture: the test inbox then keeps what your code sends.',
    link: { label: 'Open delivery mode', href: '/settings/sending' },
  },
  marketing_not_approved: {
    fix: 'This server lets you send receipts, codes and other one-to-one email, but not campaigns yet. The people who run it can allow that.',
  },
  invalid_idempotent_request: {
    fix: 'An Idempotency-Key stands for one request. Use a new key for a new email, and the same key only to try the same email again.',
  },
  concurrent_idempotent_requests: {
    fix: 'The first request with this key is still running. Try again in a second with the same key: nothing is sent twice.',
  },
  missing_required_field: {
    fix: 'Add the field to the body and send it again. The body that arrived is below.',
  },
  resource_in_use: {
    fix: 'Something else still uses it. Change that first, then try again.',
  },
};
const byStatus: Record<number, Known> = {
  400: {
    fix: 'A value in the request is not accepted. Correct it first: the same request gets the same answer.',
  },
  401: { fix: 'The request was not signed in. Check the key that your code sends.' },
  403: { fix: 'The credential works, but it may not do this.' },
  404: {
    fix: 'There is nothing at this address in this environment. IDs belong to one environment: a key of another one does not find them.',
  },
  405: { fix: 'The address is right, but it does not take this method.' },
  409: { fix: 'The request clashes with something that is already there or still running.' },
  413: { fix: 'The request is too large. Send fewer or smaller attachments.' },
  422: {
    fix: 'A value in the request is not accepted. Correct it first: the same request gets the same answer.',
  },
  429: { fix: 'Wait for the seconds in the Retry-After header, then try again.' },
};
const ours: Known = {
  fix: 'This is a fault in Flare, not in your code. Try again with the same Idempotency-Key, so nothing is sent twice.',
};

export function explainLog({
  response_status: status,
  response_body: body,
  api_key: key,
}: {
  response_status: number;
  response_body: unknown;
  api_key: { id: string } | null;
}): LogHelp | null {
  if (status < 400) return null;
  const { name, code, message, hint } = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const unverified = /domain is not verified/.test(String(message)) && 'domain_unverified';
  const found = known[unverified || String(code)] ?? known[String(name)];
  const fallback = status >= 500 ? ours : byStatus[status];
  const help = found ?? {
    ...fallback,
    fix:
      typeof hint === 'string'
        ? hint
        : (fallback?.fix ?? 'Read the answer below, correct the request and send it again.'),
  };
  const link =
    help.link?.href === '/api-keys' && key
      ? { label: 'Open the API key', href: hrefOf('api-key', key) }
      : help.link;
  return {
    fix: help.fix,
    ...(typeof message === 'string' && { reason: message }),
    ...(link && { link }),
  };
}

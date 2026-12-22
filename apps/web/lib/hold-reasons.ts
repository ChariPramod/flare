import type { Help } from './email-timeline';

export type HoldReason = Help & { short: string };

const openDomains = { href: '/domains', link: 'Open domains' };
const onItsOwn = 'Nothing to do. Flare sends the email on its own as soon as it can.';
const askOperator =
  'Ask your platform operator what is needed. The email waits here until then and leaves on its own.';
const fixRecords = (record: string): HoldReason => ({
  short: `${record} record not verified`,
  meaning: `The ${record} record of the sending domain is missing or wrong.`,
  next: 'Correct the record on the domain’s page. The email leaves on its own after that.',
  ...openDomains,
});
const noRoute: HoldReason = {
  short: 'No sending route',
  meaning: 'No sending route is ready for this email.',
  next: askOperator,
};

const reasons: Record<string, HoldReason> = {
  domain_unverified: {
    short: 'Domain not verified',
    meaning: 'The sending domain is not verified.',
    next: 'Fix its DNS records. Flare then sends the email on its own.',
    ...openDomains,
  },
  dkim_dns_unverified: fixRecords('DKIM'),
  dkim_not_passing: fixRecords('DKIM'),
  spf_not_passing: fixRecords('SPF'),
  dmarc_unverified: fixRecords('DMARC'),
  dmarc_not_passing: fixRecords('DMARC'),
  sender_not_ready: {
    short: 'Domain not ready',
    meaning: 'The sending domain is not ready on any sending route.',
    next: 'Check what the domain’s page says about its records.',
    ...openDomains,
  },
  dns_evidence_unavailable: {
    short: 'DNS could not be read',
    meaning: 'Flare could not read the DNS records of the sending domain.',
    next: 'Nothing to do. Flare tries again on its own.',
  },
  sending_suspended: {
    short: 'Sending is paused',
    meaning: 'Sending is paused for your organization.',
    next: askOperator,
  },
  sending_not_approved: {
    short: 'Waiting for approval',
    meaning: 'Your organization is not approved to send yet.',
    next: askOperator,
  },
  marketing_not_approved: {
    short: 'Marketing not approved',
    meaning: 'Your organization is not approved to send marketing email.',
    next: askOperator,
  },
  classification_required: {
    short: 'No traffic classification',
    meaning: 'Flare does not know whether this email is transactional or marketing.',
    next: 'Cancel it, then send it again with a traffic classification.',
  },
  credential_unavailable: {
    short: 'API key revoked',
    meaning: 'The API key that sent this email was revoked or deleted.',
    next: 'Cancel it, then send it again with a key that still works.',
    href: '/api-keys',
    link: 'Open API keys',
  },
  credential_class_mismatch: {
    short: 'API key not allowed',
    meaning: 'The API key may not send this kind of email.',
    next: 'Cancel it, then send it again with a key made for this traffic classification.',
    href: '/api-keys',
    link: 'Open API keys',
  },
  critical_grant_required: {
    short: 'Critical sending not allowed',
    meaning: 'This route is kept for critical email, and the API key may not send that.',
    next: askOperator,
  },
  required_tls_unavailable: {
    short: 'No encrypted route',
    meaning: 'The domain only sends over encrypted connections, and no route offers one now.',
    next: 'Wait for a route, or turn off required TLS on the domain’s page.',
    ...openDomains,
  },
  sending_rate_limited: {
    short: 'Sending limit reached',
    meaning: 'Your organization reached its sending limit for the moment.',
    next: onItsOwn,
  },
  recipient_quota_exhausted: {
    short: 'Daily quota reached',
    meaning: 'Your organization reached its recipient quota for the last 24 hours.',
    next: 'Nothing to do. The email leaves on its own when quota is free again.',
  },
  route_purpose_mismatch: noRoute,
  route_required: noRoute,
  route_transport_unavailable: noRoute,
  route_unavailable: noRoute,
  route_unverified_or_disabled: noRoute,
};

export function holdReason(code: string): HoldReason {
  const text = code.replaceAll('_', ' ');
  const short = text.charAt(0).toUpperCase() + text.slice(1);
  return reasons[code] ?? { short, meaning: `${short}.`, next: askOperator };
}

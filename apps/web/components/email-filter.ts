import { problemStatuses } from '../lib/email-status';
import { rangeTimes, readRange } from './operations/address';

export const emailStatuses = [
  'scheduled',
  'queued',
  'held',
  'sent',
  'delivered',
  'opened',
  'clicked',
  'delivery_delayed',
  'bounced',
  'complained',
  'suppressed',
  'failed',
  'canceled',
];
export const reachedSteps = [
  'sent',
  'delivered',
  'opened',
  'clicked',
  'delivery_delayed',
  'bounced',
  'complained',
  'suppressed',
  'failed',
];
export const emailLinks = [
  'domain_id',
  'api_key_id',
  'template_id',
  'broadcast_id',
  'automation_id',
  'contact_id',
  'log_id',
] as const;
const kept = ['q', 'status', 'reached', 'from', 'to', 'tag', 'provider', ...emailLinks];

export const problems = problemStatuses.join(',');
export const quickFilters = [
  { value: '', label: 'All' },
  { value: problems, label: 'Problems' },
  { value: 'held', label: 'On hold' },
  { value: 'scheduled', label: 'Scheduled' },
];

export function readStatus(value: string | null) {
  const asked = new Set((value ?? '').split(','));
  const known = emailStatuses.filter((status) => asked.has(status));
  return known.length === problemStatuses.length &&
    problemStatuses.every((status) => asked.has(status))
    ? problems
    : known.join(',');
}

export function readEmailFilter(params: URLSearchParams) {
  const range = readRange(params);
  const times = range && rangeTimes(range, new Date(`${range.end}T23:59:59.999`));
  const search = params.get('q') ?? '';
  const status = readStatus(params.get('status'));
  const reached = reachedSteps.find((step) => step === params.get('reached')) ?? '';
  const links: Record<string, string> = {};
  for (const key of emailLinks) {
    const value = params.get(key);
    if (value) links[key] = value;
  }
  const to = params.get('to') ?? '';
  const recipient = to.includes('@') ? to : '';
  const from = params.get('from') ?? '';
  const sender = from.includes('@') ? from : '';
  const tag = params.get('tag') ?? '';
  const provider = params.get('provider') ?? '';
  const filter: Record<string, string> = {
    ...(search && { q: search }),
    ...(status && { status }),
    ...(reached && { reached }),
    ...(tag && { tag }),
    ...(provider && { provider }),
    ...(recipient && { to: recipient }),
    ...(sender && { from: sender }),
    ...links,
    ...(times && { created_after: times.from, created_before: times.to }),
  };
  return { search, status, recipient, sender, links, range, filter };
}

export const noEmailFilter = Object.fromEntries(kept.map((key) => [key, '']));

export function emailPlace(params: URLSearchParams) {
  const place = new URLSearchParams();
  for (const key of kept) {
    const value = params.get(key);
    if (value) place.set(key, value);
  }
  return place.size ? `?${place}` : '';
}

export type EmailTag = { name: string; value: string };
export const tagText = ({ name, value }: EmailTag) => (value ? `${name}:${value}` : name);
export const tagHref = (tag: EmailTag) => `/emails?${new URLSearchParams({ tag: tagText(tag) })}`;

export function readTags(text: string): EmailTag[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf(':');
      return at < 0
        ? { name: part, value: '' }
        : { name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() };
    });
}

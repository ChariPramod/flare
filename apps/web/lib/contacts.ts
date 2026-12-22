export type ContactRow = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  properties: Record<string, unknown>;
  unsubscribed: boolean;
  unsubscribed_at?: string | null;
  blocked_reason?: string | null;
  created_at: string;
};
export type ContactLine = Omit<ContactRow, 'properties' | 'blocked_reason'> & {
  properties: Record<string, { type: string; value: unknown }>;
  suppression: { reason: string; created_at: string } | null;
  consent_source: string | null;
  segments: { id: string; name: string }[];
  opens: number;
  clicks: number;
  last_activity_at: string | null;
};
export type ContactStatus = 'subscribed' | 'unsubscribed' | 'blocked';
export const statusLabels: Record<ContactStatus, string> = {
  subscribed: 'Subscribed',
  unsubscribed: 'Unsubscribed',
  blocked: 'Blocked',
};
const reasons: Record<string, string> = {
  manual: 'Someone on your team blocked this address.',
  hard_bounce: 'The address does not exist, so an earlier email came back.',
  soft_bounce: 'Several emails in a row came back.',
  unknown_bounce: 'An earlier email came back.',
  complaint: 'This person marked an earlier email as spam.',
};
const sources: Record<string, [label: string, sentence: string]> = {
  dashboard: ['Your team', 'Someone on your team added this person by hand.'],
  import: ['Import', 'This person came in with an imported file.'],
  api: ['Your app', 'Your own app or website added this person.'],
  automation: ['Automation', 'An automation added this person.'],
  recipient: ['Their choice', 'This person chose to receive your email.'],
};
export const sourceLabel = (source: string | null) =>
  source ? (sources[source]?.[0] ?? source) : 'Not recorded';
export const sourceText = (source: string | null) =>
  (source && sources[source]?.[1]) || 'There is no record of how this person agreed.';
export const contactStatus = ({
  unsubscribed,
  blocked_reason,
  suppression,
}: Pick<ContactRow, 'unsubscribed' | 'blocked_reason'> & {
  suppression?: ContactLine['suppression'];
}): ContactStatus =>
  unsubscribed ? 'unsubscribed' : (blocked_reason ?? suppression) ? 'blocked' : 'subscribed';
export const blockedText = (reason: string) => reasons[reason] ?? 'This address is blocked.';
export const contactName = (contact: Pick<ContactRow, 'first_name' | 'last_name'>) =>
  [contact.first_name, contact.last_name].filter(Boolean).join(' ');
export const people = (count: number) =>
  `${count.toLocaleString('en')} ${count === 1 ? 'person' : 'people'}`;

export const contactLinks = ['list_id', 'segment_id', 'topic_id', 'broadcast_id'] as const;
export type ContactFilters = { q: string; status: string } & Record<
  (typeof contactLinks)[number],
  string
>;
export const noContactFilters: ContactFilters = {
  q: '',
  status: '',
  list_id: '',
  segment_id: '',
  topic_id: '',
  broadcast_id: '',
};
export function readFilters(search: string): ContactFilters {
  const params = new URLSearchParams(search);
  const found = { ...noContactFilters, q: params.get('q') ?? '' };
  if (Object.hasOwn(statusLabels, params.get('status') ?? '')) found.status = params.get('status')!;
  for (const key of contactLinks) found[key] = params.get(key) ?? '';
  return found;
}
export function filterQuery(filters: ContactFilters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
}

export const contactSorts = [
  'email',
  'segments',
  'opens',
  'clicks',
  'consent_source',
  'last_activity_at',
  'created_at',
] as const;
export type ContactSort = { column: string; direction: 'ascending' | 'descending' };
export const newestFirst: ContactSort = { column: 'created_at', direction: 'descending' };
export type ContactPlace = { page: number; after: string; before: string };
export const firstPlace: ContactPlace = { page: 1, after: '', before: '' };

export function readSort(search: string): ContactSort {
  const params = new URLSearchParams(search);
  const column = params.get('sort') ?? '';
  if (!(contactSorts as readonly string[]).includes(column)) return newestFirst;
  return { column, direction: params.get('order') === 'asc' ? 'ascending' : 'descending' };
}
export function readPlace(search: string): ContactPlace {
  const params = new URLSearchParams(search);
  const after = params.get('after') ?? '';
  const before = after ? '' : (params.get('before') ?? '');
  const page = Math.trunc(Number(params.get('page')));
  return page > 1 && (after || before) ? { page, after, before } : firstPlace;
}

const orderOf = ({ direction }: ContactSort) => (direction === 'ascending' ? 'asc' : 'desc');
const isUsual = ({ column, direction }: ContactSort) =>
  column === newestFirst.column && direction === newestFirst.direction;

export function contactAddress(filters: ContactFilters, sort: ContactSort, place: ContactPlace) {
  const address = new URLSearchParams(filterQuery(filters));
  if (!isUsual(sort)) {
    address.set('sort', sort.column);
    address.set('order', orderOf(sort));
  }
  if (place.page > 1) {
    address.set('page', String(place.page));
    if (place.after) address.set('after', place.after);
    if (place.before) address.set('before', place.before);
  }
  return address.toString();
}

export function matching({ q, ...rest }: ContactFilters): Record<string, string> {
  return Object.fromEntries(
    Object.entries({ search: q.trim(), ...rest }).filter(([, value]) => value),
  );
}

export function contactQuery(
  filters: ContactFilters,
  sort: ContactSort,
  { after, before }: Pick<ContactPlace, 'after' | 'before'> = firstPlace,
) {
  return new URLSearchParams({
    ...matching(filters),
    sort: sort.column,
    order: orderOf(sort),
    ...(after && { after }),
    ...(before && { before }),
  }).toString();
}

export type ContactRow = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  properties: Record<string, unknown>;
  unsubscribed: boolean;
  unsubscribed_at?: string | null;
  blocked_reason?: string | null;
  created_at: string;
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
export const contactStatus = (contact: ContactRow): ContactStatus =>
  contact.unsubscribed ? 'unsubscribed' : contact.blocked_reason ? 'blocked' : 'subscribed';
export const blockedText = (reason: string) => reasons[reason] ?? 'This address is blocked.';
export const contactName = (contact: ContactRow) =>
  [contact.first_name, contact.last_name].filter(Boolean).join(' ');

export type ContactFilters = { q: string; status: string; list_id: string; segment_id: string };
export function readFilters(search: string): ContactFilters {
  const params = new URLSearchParams(search);
  return {
    q: params.get('q') ?? '',
    status: Object.hasOwn(statusLabels, params.get('status') ?? '') ? params.get('status')! : '',
    list_id: params.get('list_id') ?? '',
    segment_id: params.get('segment_id') ?? '',
  };
}
export function filterQuery(filters: ContactFilters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
}

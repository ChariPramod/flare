import { addDays, addMonths, localToday } from './ds/dates';

export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  permission: string;
  domain_id: string | null;
  can_manage_keys: boolean;
  allow_publish: boolean;
  allowed_ips: string[];
  created_at: string;
  last_used_at: string | null;
  last_used_ip: string | null;
  expires_at: string | null;
  status: 'active' | 'revoked' | 'expired';
  revoked_at: string | null;
  replaced_by: string | null;
  requests?: number;
  errors?: number;
  sends?: number;
};
export type NewKey = ApiKey & {
  token: string;
  previous?: { id: string; expires_at: string };
};

const access: Record<string, string> = {
  full_access: 'Full access',
  read_only: 'Read only',
  sending_access: 'Sending only',
};
export const accessName = (permission: string) => access[permission] ?? permission;
export const endName = (status: string) => (status === 'expired' ? 'Expired' : 'Revoked');

export const everyDomain = 'all';
export const lifetimes = [
  { value: 'never', label: 'Never' },
  { value: '7', label: 'In 7 days' },
  { value: '30', label: 'In 30 days' },
  { value: '90', label: 'In 90 days' },
  { value: 'year', label: 'In one year' },
  { value: 'date', label: 'On a date' },
];
export const overlaps = [
  { value: '0s', label: 'Stop it at once', hours: 0 },
  { value: '1h', label: 'One hour', hours: 1 },
  { value: '24h', label: 'One day', hours: 24 },
  { value: '7 days', label: 'Seven days', hours: 168 },
  { value: '30 days', label: '30 days', hours: 720 },
];
export const overlapEnd = (overlap: string, now: Date) =>
  new Date(
    now.getTime() + (overlaps.find(({ value }) => value === overlap)?.hours ?? 0) * 3_600_000,
  ).toISOString();

export function expiryOf(lifetime: string, day: string | null, now: Date) {
  if (lifetime === 'never') return undefined;
  const today = localToday(now);
  const last =
    lifetime === 'date'
      ? day
      : lifetime === 'year'
        ? addMonths(today, 12)
        : addDays(today, Number(lifetime));
  return last ? new Date(`${last}T23:59:59`).toISOString() : undefined;
}

const soon = 7 * 24 * 60 * 60 * 1000;
export const endsSoon = (expires: string | null, now: Date) =>
  expires !== null && Date.parse(expires) - now.getTime() <= soon;

const part = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const four = new RegExp(`^${part}(?:\\.${part}){3}$`);
const six = (address: string) => {
  if (!address.includes(':') || !/^[\da-f:.]+$/i.test(address)) return false;
  try {
    return Boolean(new URL(`http://[${address}]/`));
  } catch {
    return false;
  }
};

export function addressProblem(value: string): string | null {
  const [address = '', size, ...rest] = value.trim().split('/');
  const most = four.test(address) ? 32 : six(address) ? 128 : 0;
  const sized = size === undefined || (/^\d{1,3}$/.test(size) && Number(size) <= most);
  return most && sized && !rest.length
    ? null
    : 'Use an address like 203.0.113.9 or a range like 203.0.113.0/24.';
}

export const worksFrom = (addresses: string[]) =>
  addresses.length === 0
    ? 'Anywhere'
    : addresses.length === 1
      ? addresses[0]!
      : `${addresses.length} addresses`;

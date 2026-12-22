import type { WritableSettings } from './use-settings';
import { daysText } from './retention';

export type Counts = {
  domains: number;
  verified_domains: number;
  api_keys: number;
  webhooks: number;
  templates: number;
  contacts: number;
  workflows: number;
};
export type ComparedEnvironment = WritableSettings & {
  id: string;
  name: string;
  production?: boolean;
  verified_domains: number;
  active_api_keys: number;
  counts?: Counts;
};
export type ComparedRow = { label: string; href: string; values: string[]; differs: boolean };

const modeNames = {
  live: 'Live: real recipients',
  capture: 'Capture: nothing is sent',
  redirect: 'Redirect',
};

type Read = (environment: ComparedEnvironment) => string | undefined;
const count =
  (key: keyof Counts): Read =>
  ({ counts }) =>
    counts?.[key]?.toLocaleString();

const settingRows: [string, string, Read][] = [
  [
    'Delivery mode',
    '/settings/sending',
    ({ delivery_mode: mode, redirect_to: to }) =>
      mode === 'redirect' && to ? `Redirect to ${to}` : modeNames[mode],
  ],
  [
    'Default sender',
    '/settings/sending',
    ({ default_from: sender }) => (sender === undefined ? undefined : (sender ?? 'None')),
  ],
  [
    'Default reply address',
    '/settings/sending',
    ({ default_reply_to: address }) => (address === undefined ? undefined : (address ?? 'None')),
  ],
  [
    'Email content',
    '/settings/privacy',
    ({ store_content: kept, content_retention_days: days }) => {
      if (kept === undefined) return undefined;
      if (!kept) return 'Deleted once sent';
      return days === null ? 'Kept' : `Kept for ${daysText(days)}`;
    },
  ],
  [
    'Request bodies in logs',
    '/settings/privacy',
    ({ log_bodies: kept }) => (kept === undefined ? undefined : kept ? 'Kept' : 'Not kept'),
  ],
  [
    'Logs',
    '/settings/privacy',
    ({ log_retention_days: days }) => {
      if (days === undefined) return undefined;
      return days === null ? 'Kept as long as this server allows' : `Kept for ${daysText(days)}`;
    },
  ],
];

const contentRows: [string, string, Read][] = [
  [
    'Domains',
    '/domains',
    ({ counts, verified_domains: verified }) => {
      if (!counts) return `${verified} verified`;
      return counts.domains ? `${counts.domains}, ${counts.verified_domains} verified` : '0';
    },
  ],
  ['Active API keys', '/api-keys', ({ active_api_keys: keys }) => keys.toLocaleString()],
  ['Webhooks', '/webhooks', count('webhooks')],
  ['Templates', '/templates', count('templates')],
  ['Workflows', '/workflows', count('workflows')],
  ['Contacts', '/contacts', count('contacts')],
];

const compared = (rows: [string, string, Read][], environments: ComparedEnvironment[]) =>
  rows.flatMap(([label, href, read]): ComparedRow[] => {
    const values = environments.map(read);
    if (values.some((value) => value === undefined)) return [];
    return [{ label, href, values: values as string[], differs: new Set(values).size > 1 }];
  });

export const compareSettings = (environments: ComparedEnvironment[]) =>
  compared(settingRows, environments);
export const compareContents = (environments: ComparedEnvironment[]) =>
  compared(contentRows, environments);

import type { HomeCampaign } from '../lib/campaign-home';
import {
  withoutGaps,
  type ActivityUnit,
  type Moment,
  type Statistics,
} from '../lib/campaign-report';
import { clock } from './side-panel/sections/numbers';

export type SentCampaign = HomeCampaign & { started_at?: string | null };
export type RateKey = 'delivered' | 'opened' | 'clicked' | 'bounced' | 'unsubscribed';
export type Rates = Partial<Record<RateKey, number>>;

const share = (part: number, whole: number) => (whole ? Math.min(100, (part / whole) * 100) : 0);

export function rateText(part: number, whole: number) {
  if (!whole) return '—';
  const value = share(part, whole);
  if (value > 0 && value < 0.05) return '<0.1%';
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

type Numbers = Pick<Statistics, 'sent' | 'delivered' | 'opened' | 'clicked'>;
const mainRates = ({ sent, delivered, opened, clicked }: Numbers) => ({
  delivered: share(delivered, sent),
  opened: share(opened, delivered),
  clicked: share(clicked, delivered),
});

export const ratesOf = (counts: Statistics): Required<Rates> => ({
  ...mainRates(counts),
  bounced: share(counts.bounced, counts.sent),
  unsubscribed: share(counts.unsubscribed, counts.delivered),
});

const startOf = (campaign: SentCampaign) =>
  campaign.started_at ?? campaign.scheduled_at ?? campaign.created_at;

export function earlierCampaigns(campaigns: SentCampaign[], id: string, limit = 10) {
  const current = campaigns.find((campaign) => campaign.id === id);
  if (!current) return [];
  return campaigns
    .filter(
      (campaign) =>
        campaign.status === 'sent' &&
        campaign.id !== id &&
        startOf(campaign) < startOf(current) &&
        Boolean(campaign.results?.sent),
    )
    .toSorted((a, b) => startOf(b).localeCompare(startOf(a)))
    .slice(0, limit);
}

export type BreakdownRow = { broadcast_id: string; unsubscribed: number };

export function averageRates(earlier: SentCampaign[], left?: Map<string, number>): Rates {
  if (!earlier.length) return {};
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const rates = earlier.map((campaign) => mainRates(campaign.results!));
  const averages: Rates = {
    delivered: mean(rates.map(({ delivered }) => delivered)),
    opened: mean(rates.map(({ opened }) => opened)),
    clicked: mean(rates.map(({ clicked }) => clicked)),
    bounced: mean(rates.map(({ delivered }) => 100 - delivered)),
  };
  if (left)
    averages.unsubscribed = mean(
      earlier.map(({ id, results }) => share(left.get(id) ?? 0, results!.delivered)),
    );
  return averages;
}

export type Device = 'phone' | 'computer' | 'tablet' | 'unknown';

export function deviceOf(userAgent = ''): Device {
  if (/ImageProxy|YahooMailProxy|bot\b/i.test(userAgent)) return 'unknown';
  if (/iPad|Tablet|Kindle|Silk/i.test(userAgent)) return 'tablet';
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? 'phone' : 'tablet';
  if (/iPhone|iPod|Mobile/i.test(userAgent)) return 'phone';
  if (/Windows|Macintosh|X11|Linux|CrOS/i.test(userAgent)) return 'computer';
  return 'unknown';
}

export const devicePhrase: Record<Device, string> = {
  phone: 'On a phone',
  computer: 'On a computer',
  tablet: 'On a tablet',
  unknown: 'Through a mail service that hides the device',
};

export type OpenEvent = {
  data?: {
    broadcast_id?: string;
    email_id?: string;
    automated?: boolean;
    open?: { userAgent?: string };
  };
};

export function openDevices(events: OpenEvent[], id: string) {
  const people = new Map<string, Device>();
  for (const { data } of events) {
    if (data?.broadcast_id !== id || !data.email_id || data.automated) continue;
    const device = deviceOf(data.open?.userAgent);
    const known = people.get(data.email_id);
    if (!known || known === 'unknown') people.set(data.email_id, device);
  }
  const count = (device: Device) => [...people.values()].filter((value) => value === device).length;
  return {
    people: people.size,
    phone: count('phone'),
    computer: count('computer'),
    tablet: count('tablet'),
    unknown: count('unknown'),
  };
}

export function momentName(at: string, unit: ActivityUnit) {
  const date = new Date(at);
  const day = date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(unit === 'day' ? { timeZone: 'UTC' } : {}),
  });
  return unit === 'day'
    ? { label: day, title: `${day} (UTC)` }
    : { label: clock(date), title: `${day}, ${clock(date)}` };
}

type Activity = { unit: ActivityUnit | null; data: Moment[] };
type Measure = 'delivered' | 'opened' | 'clicked' | 'unsubscribed';

export function overTime({ unit, data }: Activity) {
  const rows = unit ? withoutGaps(unit, data) : [];
  const names = rows.map(({ at }) => momentName(at, unit!));
  return {
    labels: names.map(({ label }) => label),
    titles: names.map(({ title }) => title),
    values: (key: Measure) => rows.map((row) => row[key]),
  };
}

export function sinceSending(activity: Activity) {
  const { labels, titles, values } = overTime(activity);
  if (!labels.length) return { labels, titles, opened: [], clicked: [] };
  const running = (key: Measure) => {
    let sum = 0;
    return [0, ...values(key).map((value) => (sum += value))];
  };
  return {
    labels: ['Sent', ...labels],
    titles: ['When it was sent', ...titles],
    opened: running('opened'),
    clicked: running('clicked'),
  };
}

export type ClickedLink = { id: string; url: string; clicks: number; unique_clicks: number };

export function linkNames(links: ClickedLink[]) {
  const parts = links.map(({ url }) => {
    try {
      const { host, pathname, search, hash } = new URL(url);
      return { url, host, path: `${pathname}${search}${hash}` };
    } catch {
      return { url, host: '', path: url };
    }
  });
  const hosts = new Set(parts.map(({ host }) => host));
  const shared = hosts.size === 1 && parts.length > 0 ? parts[0]!.host : '';
  const short = parts.map(({ url, host, path }) => (shared ? path : host ? host + path : url));
  const clear = new Set(short).size === short.length;
  return {
    host: clear ? shared : '',
    names: clear ? short : parts.map(({ url }) => url),
  };
}

export type EmailMoment = {
  at: string;
  type: string;
  summary?: string;
  data?: {
    open?: { userAgent?: string };
    click?: { link?: string; userAgent?: string };
    automated?: boolean;
    reason?: string;
  };
};
export type PersonEvent = {
  at: string;
  name: string;
  detail?: string;
  tone: 'faint' | 'sage' | 'blue' | 'red' | 'amber';
};

const plainEvents: Record<string, [string, PersonEvent['tone']]> = {
  'email.sent': ['Sent', 'faint'],
  'email.delivered': ['Delivered', 'sage'],
  'email.delivery_delayed': ['Delayed', 'amber'],
  'email.bounced': ['Bounced', 'red'],
  'email.complained': ['Marked as spam', 'red'],
  'email.failed': ['Failed', 'red'],
  'email.suppressed': ['Not sent: blocked address', 'red'],
  'contact.unsubscribed': ['Unsubscribed', 'amber'],
};

export function personEvents(moments: EmailMoment[], sender?: string): PersonEvent[] {
  let opened = 0;
  return moments.flatMap(({ at, type, summary, data }): PersonEvent[] => {
    if (type === 'email.opened') {
      opened += 1;
      return [
        {
          at,
          name: opened > 1 ? 'Opened again' : 'Opened',
          detail: data?.automated
            ? 'By a mail app, not by the person'
            : devicePhrase[deviceOf(data?.open?.userAgent)],
          tone: 'sage',
        },
      ];
    }
    if (type === 'email.clicked')
      return [{ at, name: 'Clicked', detail: data?.click?.link ?? summary, tone: 'blue' }];
    const plain = plainEvents[type];
    if (!plain) return [];
    const detail = type === 'email.sent' ? sender && `From ${sender}` : summary;
    return [{ at, name: plain[0], detail: detail || undefined, tone: plain[1] }];
  });
}

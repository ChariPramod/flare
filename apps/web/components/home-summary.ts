import { wasSent, type HomeCampaign } from '../lib/campaign-home';
import { campaignStatus } from '../lib/campaign-report';
import { rateText } from './campaign-report-data';
import { byDay, sentence, type AuditRow } from './side-panel/sections/activity';
import { dayStart, type Volume } from './side-panel/sections/numbers';

export type Campaign = HomeCampaign & {
  started_at?: string | null;
  variants?: unknown[];
};
export type DayVolume = Volume & { unique_clicked: number };

const people = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? 'person has' : 'people have'}`;
const short = (name: string) => (name.length > 60 ? `${name.slice(0, 59).trimEnd()}…` : name);

export function greeting(name: string, now: Date) {
  const hour = now.getHours();
  const part = hour < 5 || hour >= 18 ? 'evening' : hour < 12 ? 'morning' : 'afternoon';
  const first = name.trim().split(/\s+/)[0];
  return first ? `Good ${part}, ${first}` : `Good ${part}`;
}

type Measure = 'sent' | 'delivered' | 'opened' | 'clicked';

export const sentAt = (campaign: Campaign) =>
  campaign.started_at ?? campaign.scheduled_at ?? campaign.created_at;

export const lastSent = (campaigns: Campaign[]) =>
  campaigns
    .filter((campaign) => wasSent(campaign) && campaignStatus(campaign).label !== 'Failed')
    .toSorted((a, b) => sentAt(b).localeCompare(sentAt(a)))[0];

function sentWhen(value: string, now: Date) {
  const at = new Date(value);
  if (at >= dayStart(now)) {
    const hour = at.getHours();
    return `this ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`;
  }
  if (at >= dayStart(now, 1)) return 'yesterday';
  if (at >= dayStart(now, 6)) return `on ${at.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}`;
}

export function goesOut(value: string, now: Date) {
  const minutes = Math.round((Date.parse(value) - now.getTime()) / 60000);
  if (minutes < 1) return 'Goes out any moment now';
  const [amount, unit] =
    minutes < 60
      ? [minutes, 'minute']
      : minutes < 1440
        ? [Math.round(minutes / 60), 'hour']
        : [Math.round(minutes / 1440), 'day'];
  return `Goes out in ${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

export function lastCampaignSentence(campaign: Campaign | undefined, now: Date) {
  if (!campaign) return 'Nothing has been sent yet. Your first campaign starts here.';
  const name = short(campaign.name);
  const results = campaign.results;
  const status = campaignStatus(campaign).label;
  if (status === 'Waiting') return `${name} is waiting to go on. Open it to see why.`;
  if (campaign.status === 'sending')
    return results
      ? `${name} is going out now. ${results.sent.toLocaleString()} of ${results.recipients.toLocaleString()} sent so far.`
      : `${name} is going out now.`;
  const out = `${name} went out ${sentWhen(sentAt(campaign), now)}.`;
  if (!results) return out;
  return results.opened
    ? `${out} ${people(results.opened)} opened it so far.`
    : `${out} Nobody has opened it yet.`;
}

export function recentCampaigns(
  campaigns: Campaign[],
  hero: Campaign | undefined,
  limit = 5,
): Campaign[] {
  const upcoming = campaigns
    .filter(({ status }) => status === 'scheduled')
    .toSorted((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))
    .slice(0, 3);
  const rest = campaigns.filter(({ id, status }) => status !== 'scheduled' && id !== hero?.id);
  return [...upcoming, ...rest].slice(0, limit);
}

const dayKey = (at: Date) =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

export function volumeTiles(rows: DayVolume[], now: Date, days: number) {
  const byKey = new Map(rows.map((row) => [row.period.slice(0, 10), row]));
  const all = Array.from({ length: days * 2 }, (_, index) => {
    const at = dayStart(now, days * 2 - 1 - index);
    const row = byKey.get(dayKey(at));
    const sent = row?.sent ?? 0;
    return {
      at,
      sent,
      delivered: Math.max(0, sent - (row?.bounced ?? 0)),
      opened: row?.unique_opened ?? 0,
      clicked: row?.unique_clicked ?? 0,
    };
  });
  const before = all.slice(0, days);
  const current = all.slice(days);
  const titles = current.map(({ at }) =>
    at.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
  );
  const total = (list: typeof all, key: Measure) => list.reduce((sum, day) => sum + day[key], 0);
  const tile = (label: string, key: Measure, note: string) => {
    const value = total(current, key);
    const past = total(before, key);
    return {
      label,
      value,
      note,
      titles,
      values: current.map((day) => day[key]),
      ...(past ? { change: ((value - past) / past) * 100 } : {}),
    };
  };
  const [sent, delivered] = [total(current, 'sent'), total(current, 'delivered')];
  const share = (part: number, whole: number, of: string) =>
    whole ? `${rateText(part, whole)} of ${of}` : 'Nothing sent yet';
  return [
    tile('Sent', 'sent', `in the last ${days} days`),
    tile('Delivered', 'delivered', share(delivered, sent, 'sent')),
    tile('Opened', 'opened', share(total(current, 'opened'), delivered, 'delivered')),
    tile('Clicked', 'clicked', share(total(current, 'clicked'), delivered, 'delivered')),
  ];
}

export type MailEvent = {
  id: string;
  type: string;
  created_at: string;
  data?: { id?: string; name?: string; to?: string[] | string; winner?: string };
};
export const mailEvents = [
  'broadcast.sent',
  'broadcast.winner_chosen',
  'email.bounced',
  'email.complained',
];
export type Fact = {
  id: string;
  created_at: string;
  kind: string;
  text: string;
  detail?: string;
  href?: string;
  failed: boolean;
  times: number;
};

const pages: Record<string, string> = {
  automation: 'automations',
  broadcast: 'broadcasts',
  domain: 'domains',
  template: 'templates',
};

function fromAudit({ id, action, resource_id, created_at }: AuditRow, names: Map<string, string>) {
  const kind = action.split('.')[0]!;
  const name = resource_id ? names.get(resource_id) : undefined;
  return {
    id,
    created_at,
    kind,
    text: sentence(action),
    detail: name,
    href: name && pages[kind] ? `/${pages[kind]}/${resource_id}` : undefined,
    failed: /fail|reject|suspend/.test(action),
  };
}

function fromMail({ id, type, created_at, data = {} }: MailEvent) {
  const campaign = { id, created_at, kind: 'broadcast', detail: data.name, failed: false };
  const href = data.id && `/broadcasts/${data.id}`;
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  if (type === 'broadcast.sent') return { ...campaign, href, text: 'Campaign sent' };
  if (type === 'broadcast.winner_chosen')
    return {
      ...campaign,
      href,
      text: data.winner ? `Version ${data.winner} won` : 'Winner chosen',
    };
  const text = type === 'email.bounced' ? 'Email bounced' : 'Marked as spam';
  return { id, created_at, kind: type, text, detail: to, failed: true };
}

export function recentActivity(
  audit: AuditRow[],
  mail: MailEvent[],
  names: Map<string, string>,
  now: Date,
  limit: number,
) {
  const rows = [...audit.map((row) => fromAudit(row, names)), ...mail.map(fromMail)].toSorted(
    (a, b) => b.created_at.localeCompare(a.created_at),
  );
  let left = limit;
  return byDay(rows, now)
    .map(({ label, items }) => {
      const facts: Fact[] = [];
      for (const row of items) {
        const last = facts.at(-1);
        const same =
          last?.text === row.text && (row.kind.startsWith('email.') || last.detail === row.detail);
        if (same) {
          last.times += 1;
          if (last.detail !== row.detail) last.detail = undefined;
        } else if (left-- > 0) facts.push({ ...row, times: 1 });
        else break;
      }
      return { label, items: facts };
    })
    .filter(({ items }) => items.length > 0);
}

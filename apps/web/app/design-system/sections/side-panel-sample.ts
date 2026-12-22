import type { AuditRow } from '../../../components/side-panel/sections/activity';
import type {
  ApiKey,
  AutomationRow,
  Listed,
  TestEmail,
  Webhook,
} from '../../../components/side-panel/sections/data';
import { dayStart, type Volume } from '../../../components/side-panel/sections/numbers';
import type { Session } from '../../../lib/api';
import type { ContactSummary, HomeDomain, SendingPolicy } from '../../../lib/campaign-home';
import { nextCampaigns } from '../../../lib/campaign-root';

const minute = 60000;
const hour = 60 * minute;
const day = 24 * hour;
const before = (time: number) => new Date(Date.now() - time).toISOString();
const today = (part: number) =>
  new Date(Date.now() - (Date.now() - dayStart(new Date()).getTime()) * (1 - part)).toISOString();
const yesterday = (at: number, minutes: number) =>
  new Date(dayStart(new Date(), 1).getTime() + at * hour + minutes * minute).toISOString();
const coming = (weekday: number, at: number, minutes: number) => {
  const now = new Date();
  const ahead = (weekday - now.getDay() + 7) % 7 || 7;
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + ahead,
    at,
    minutes,
  ).toISOString();
};

export function sampleSession(id: string, production: boolean): Session {
  const environments = [
    { id: production ? id : `${id}-production`, name: 'Production' },
    { id: production ? `${id}-development` : id, name: 'Development' },
  ];
  return {
    user: {
      id,
      name: 'Maya Okafor',
      email: 'maya@northwind.example',
      mfa_enabled: true,
      staff: false,
    },
    principal: { orgId: 'northwind', environmentId: id, role: 'owner', production },
    organizations: [{ id: 'northwind', name: 'Northwind Studio', role: 'owner', environments }],
  };
}

const byHour = [
  16, 10, 8, 6, 10, 18, 34, 48, 70, 86, 96, 102, 92, 80, 82, 96, 90, 72, 56, 44, 34, 26, 18, 10,
];
const volume = (at: Date, sent: number, rest: Partial<Volume> = {}): Volume => ({
  period: at.toISOString(),
  sent,
  bounced: 0,
  delivered: sent,
  failed: 0,
  suppressed: 0,
  unique_opened: 0,
  unsubscribed: 0,
  ...rest,
});

function timeline(path: string) {
  const query = new URLSearchParams(path.split('?')[1]);
  const start = new Date(query.get('start_date')!);
  const daily = query.get('granularity') === 'daily';
  const length = Math.ceil((Date.now() - start.getTime()) / (daily ? day : hour));
  const data = Array.from({ length }, (_, index) => {
    const at = new Date(start.getTime() + index * (daily ? day : hour));
    if (daily) {
      const sent = 1100 + ((index * 37) % 180);
      return volume(at, sent, {
        bounced: index % 3 ? 5 : 4,
        failed: index % 4 ? 0 : 1,
        unique_opened: Math.round(sent * 0.454),
        unsubscribed: 1 + Math.floor((index * 3) / length),
      });
    }
    const quiet = length - index > 24 ? 0.55 + ((Math.floor(index / 24) * 3) % 5) / 10 : 1;
    const sent = Math.round(byHour[at.getHours()]! * quiet);
    return volume(at, sent, { bounced: [9, 13, 17].includes(at.getHours()) ? 1 : 0 });
  });
  const sum = (key: Exclude<keyof Volume, 'period'>) =>
    data.reduce((total, row) => total + row[key], 0);
  return {
    data,
    totals: volume(start, sum('sent'), {
      bounced: sum('bounced'),
      failed: sum('failed'),
      unique_opened: sum('unique_opened'),
      unsubscribed: sum('unsubscribed'),
    }),
  };
}

const rates = {
  totals: { sent: 8240 },
  rates: { open: 0.452, click: 0.123, bounce: 0.004 },
  series: [38, 40, 39, 43, 42, 46, 49].map((opened, index) => ({
    sent: 100,
    sent_recipients: 1000,
    opened,
    clicked: [9, 8.6, 10.4, 10, 11.6, 11, 12.8][index]!,
    bounced: [8, 7.6, 8.2, 6, 5.4, 5.6, 4][index]!,
  })),
};

const campaign = <T>(id: string, name: string, size: number | null, rest: T) => ({
  id,
  name,
  audience: { segment: null, size },
  ...rest,
});
const step = (id: string, type: string, next?: string) => ({ id, type, next });
const flow = (trigger: string, ...types: string[]) => ({
  trigger,
  entry: '0',
  steps: types.map((type, index) => step(String(index), type, String(index + 1))),
});
const automation = (
  id: string,
  name: string,
  runs: number,
  definition: AutomationRow['definition'],
): AutomationRow => ({ id, identifier: id, name, enabled: true, runs, definition });
const domain = (id: string, status: string): HomeDomain => ({
  id,
  name: `${id}.northwind.example`,
  status,
  sending: true,
});
const key = (name: string, prefix: string, used: number): ApiKey => ({
  id: prefix,
  name,
  prefix,
  created_at: before(200 * day),
  last_used_at: before(used),
  revoked_at: null,
});
const hook = (id: string): Webhook => ({
  id,
  name: `/hooks/${id}`,
  url: `https://northwind.example/hooks/${id}`,
  enabled: true,
});
const event = (id: string, action: string, created_at: string): AuditRow => ({
  id,
  action,
  created_at,
  resource_id: null,
});
const inbox = (id: string, subject: string, to: string, ago: number): TestEmail => ({
  id,
  subject,
  to: [`${to}@northwind.example`],
  created_at: before(ago),
});
const list = <T>(data: T[], has_more = false): Listed<T> => ({ data, has_more });
const health = (success_rate: number, attempts: number) => ({ success_rate, attempts, waiting: 0 });
const request = (id: string, path: string, status: number, ago: number) => ({
  id,
  path,
  status,
  created_at: before(ago),
});
const run = (id: string, workflow_id: string, status: string, created_at: string) => ({
  id,
  workflow_id,
  status,
  created_at,
});

export function sampleAnswers(verified: boolean): Record<string, unknown> {
  return {
    'sending-policy': {
      state: 'approved',
      marketing_enabled: true,
      daily_limit: 5000,
      usage: { reserved: 0, sent_24h: 1204 },
    } satisfies SendingPolicy,
    'contacts/summary': {
      total: 11824,
      subscribed: 11772,
      unsubscribed: 12,
      blocked: 26,
      added_30d: 318,
      unsubscribed_30d: 12,
    } satisfies ContactSummary,
    'platform/broadcasts?limit=1&include=statuses': { ...list([]), statuses: { scheduled: 2 } },
    [nextCampaigns(3)]: list(
      [
        campaign('welcome', 'Welcome to Northwind', 8240, { scheduled_at: coming(4, 14, 30) }),
        campaign('webinar', 'Webinar invitation', 3120, { scheduled_at: coming(1, 9, 0) }),
      ].toSorted((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)),
    ),
    'platform/broadcasts?status=draft&sort=date&limit=3': list([
      campaign('review', 'Year in review', null, { updated_at: before(2 * hour) }),
      campaign('holiday', 'Holiday hours', null, { updated_at: before(day) }),
    ]),
    'contact-lists': [
      { id: 'newsletter', name: 'Newsletter', contact_count: 8240 },
      { id: 'customers', name: 'Customers', contact_count: 3120 },
      { id: 'beta', name: 'Beta testers', contact_count: 412 },
    ],
    'audience-segments': [
      { id: 'opened', name: 'Opened in 30 days' },
      { id: 'new', name: 'New this month' },
    ],
    'contacts?limit=1&page=1&segment_id=opened': { total: 4906 },
    'contacts?limit=1&page=1&segment_id=new': { total: 318 },
    templates: [
      { id: 'c', name: 'Product update', updated_at: before(3 * day) },
      { id: 'a', name: 'Sale announcement', updated_at: before(6 * day) },
      { id: 'b', name: 'Plain letter', updated_at: before(13 * day) },
      ...Array.from({ length: 9 }, (_, index) => ({
        id: `f${index}`,
        name: index ? `Holiday card ${index}` : 'Order receipt',
        updated_at: before((20 + index) * day),
      })),
    ],
    automations: [
      automation('welcome', 'Welcome series', 214, flow('contact.created', 'wait', 'send_email')),
      automation(
        'win-back',
        'Win back contacts',
        86,
        flow('contact.quiet', 'send_email', 'condition'),
      ),
      automation('webinar', 'Webinar reminder', 41, flow('contact.tagged', 'wait', 'send_email')),
    ],
    domains: [domain('mail', verified ? 'verified' : 'pending'), domain('news', 'pending')],
    'suppressions/summary': {
      total: 26,
      reasons: [
        { reason: 'hard_bounce', count: 21 },
        { reason: 'complaint', count: 2 },
        { reason: 'manual', count: 3 },
      ],
    },
    'platform/test-inbox?limit=25': list([
      inbox('confirm', 'Confirm your email', 'leo', 26 * minute),
      inbox('receipt', 'Your receipt', 'ines', 2 * hour),
      inbox('reset', 'Reset your password', 'tom', 5 * hour),
    ]),
    team: [
      { id: 'maya', name: 'Maya Okafor', role: 'owner' },
      { id: 'leo', name: 'Leo Brandt', role: 'admin' },
      { id: 'ines', name: 'Ines Duarte', role: 'developer' },
      { id: 'tom', name: 'Tom Whitaker', role: 'viewer' },
    ],
    'team/invites': [{}, {}],
    'api-keys': [
      key('Production server', 'fl_live_8f2a', 2 * minute),
      key('Staging worker', 'fl_live_c91d', 3 * hour),
      key('CI pipeline', 'fl_live_40be', day),
      key('Webhook replay', 'fl_live_a7e3', 6 * day),
      key('Old import script', 'fl_live_1d05', 94 * day),
    ],
    webhooks: [hook('orders'), hook('bounces'), hook('billing'), hook('legacy')],
    'platform/webhooks/orders/health': health(98, 1191),
    'platform/webhooks/bounces/health': health(99.8, 612),
    'platform/webhooks/billing/health': health(91.4, 280),
    'platform/webhooks/legacy/health': health(41.2, 34),
    'webhook-deliveries?limit=25&page=1': list([
      { id: 'one', type: 'email.bounced', status: 'pending', attempts: 1 },
      { id: 'two', type: 'email.opened', status: 'pending', attempts: 3 },
    ]),
    'platform/alerts?status=open&limit=50': list([{}, {}]),
    'dead-letters?page=1&limit=25': list([{}, {}, {}, {}, {}, {}, {}]),
    'logs/summary': {
      total: 12400,
      classes: [
        { status_class: 2, count: 11618 },
        { status_class: 4, count: 710 },
        { status_class: 5, count: 72 },
      ],
    },
    'logs?limit=5&status_class=5': list([request('a', '/v1/emails', 503, 12 * minute)]),
    'logs?limit=5&status_class=4': list([
      request('b', '/v1/emails/batch', 422, 27 * minute),
      request('c', '/v1/domains', 401, 64 * minute),
      request('d', '/v1/contacts', 429, 79 * minute),
    ]),
    'platform/health/deliverability?days=1': { status: 'healthy' },
    'audit-logs': [
      event('1', 'domain.verified', today(0.9)),
      event('2', 'webhook.failed', today(0.7)),
      event('3', 'webhook.failed', today(0.68)),
      event('4', 'webhook.failed', today(0.66)),
      event('5', 'api_key.created', today(0.5)),
      event('6', 'alert.resolved', yesterday(18, 40)),
      event('7', 'automation.updated', yesterday(16, 22)),
      event('8', 'automation.updated', yesterday(16, 20)),
      event('9', 'webhook.created', yesterday(10, 5)),
    ],
    'activity?limit=5': list([
      run('1', 'welcome-series', 'running', today(0.95)),
      run('2', 'order-receipt', 'completed', today(0.8)),
      run('3', 'trial-ending', 'failed', today(0.6)),
      run('4', 'password-reset', 'completed', yesterday(18, 40)),
      run('5', 'weekly-digest', 'completed', yesterday(9, 0)),
    ]),
  };
}

export function answer(answers: Record<string, unknown>, path: string): unknown {
  if (path.startsWith('platform/metrics/timeseries?')) return timeline(path);
  if (path.startsWith('metrics?')) return rates;
  if (path in answers) return answers[path];
  throw new Error(`No sample for ${path}`);
}

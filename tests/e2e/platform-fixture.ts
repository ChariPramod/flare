import { randomUUID } from 'node:crypto';
import { settingsFacts, writableSettings } from './environments-fixture.js';

type Row = Record<string, unknown>;
export const platformIds = {
  domain: '00000000-0000-4000-8000-0000000000d1',
  bouncedEmail: '00000000-0000-4000-8000-0000000000e1',
  testEmail: '00000000-0000-4000-8000-0000000000f1',
  rule: '00000000-0000-4000-8000-0000000000a1',
};
const otherDomain = '00000000-0000-4000-8000-0000000000d2';
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const list = (data: unknown[], has_more = false) => ({ object: 'list', has_more, data });
const rate = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 10000) / 100 : 0;

function counts(scale: number, index: number) {
  const received = Math.round(scale * (3 + Math.sin(index) + (index % 3) / 2));
  const sent = Math.round(received * 0.99);
  const bounced = Math.round(sent * (index % 4 === 3 ? 0.04 : 0.012));
  const delivered = sent - bounced;
  return {
    received,
    sent,
    delivered,
    delivery_delayed: Math.round(sent * 0.02),
    failed: Math.round(received * 0.004),
    suppressed: received - sent - Math.round(received * 0.004),
    bounced,
    bounced_permanent: bounced,
    bounced_transient: 0,
    bounced_undetermined: 0,
    complained: Math.round(delivered * 0.0012),
    unsubscribed: Math.round(delivered * 0.003),
    opened: Math.round(delivered * 0.7),
    unique_opened: Math.round(delivered * 0.45),
    clicked: Math.round(delivered * 0.11),
    unique_clicked: Math.round(delivered * 0.08),
  };
}
function withRates(row: ReturnType<typeof counts>) {
  return {
    ...row,
    delivery_rate: rate(row.delivered, row.sent),
    open_rate: rate(row.unique_opened, row.delivered),
    click_rate: rate(row.unique_clicked, row.delivered),
    bounce_rate: rate(row.bounced, row.sent),
    complaint_rate: rate(row.complained, row.delivered),
    unsubscribe_rate: rate(row.unsubscribed, row.delivered),
  };
}
function overview(params: URLSearchParams) {
  const { totals, start_date, end_date } = timeseries(params);
  const before = Object.fromEntries(
    Object.entries(totals).map(([key, value]) => [
      key,
      key.endsWith('_rate') ? Math.max(0, value - 1) : Math.round(value * 0.8),
    ]),
  ) as typeof totals;
  return {
    object: 'metrics_overview',
    start_date,
    end_date,
    totals,
    previous: { start_date, end_date: start_date, totals: before },
    change: Object.fromEntries(
      Object.entries(totals).map(([key, value]) => {
        const old = before[key as keyof typeof totals];
        if (key.endsWith('_rate')) return [key, Math.round((value - old) * 100) / 100];
        return [key, old ? Math.round(((value - old) / old) * 10000) / 100 : null];
      }),
    ),
  };
}
function heatmap(params: URLSearchParams) {
  const [weekday, hour] = params.get('metric') === 'opened' ? [2, 9] : [4, 14];
  const data = Array.from({ length: 7 * 24 }, (_, index) => ({
    weekday: Math.floor(index / 24) + 1,
    hour: index % 24,
    count: index % 24 < 7 ? 0 : (index * 7) % 40,
  })).map((cell) =>
    cell.weekday === weekday && cell.hour === hour ? { ...cell, count: 90 } : cell,
  );
  return {
    object: 'metrics_heatmap',
    metric: params.get('metric'),
    timezone: params.get('timezone'),
    total: data.reduce((sum, { count }) => sum + count, 0),
    busiest: { weekday, hour, count: 90 },
    data,
  };
}
const heldBack = {
  object: 'metrics_destinations',
  data: [
    {
      provider: 'gmail.com',
      recipients: 2210,
      sent: 2210,
      delivered: 2141,
      deferred: 0,
      waiting: 0,
      bounced: 60,
      deferral_rate: 0,
      usual_reason: null,
    },
    {
      provider: 'outlook.com',
      recipients: 890,
      sent: 870,
      delivered: 850,
      deferred: 267,
      waiting: 20,
      bounced: 8,
      deferral_rate: 30,
      usual_reason: {
        code: '4.7.650',
        meaning: 'The server limits how much email it takes from you right now.',
        message: '451 4.7.650 The mail server has been temporarily rate limited.',
        count: 260,
      },
    },
  ],
};
function speeds(params: URLSearchParams) {
  if (!params.get('granularity')) return latency;
  const series = timeseries(params).data.map(({ period }, index) => ({
    period,
    recipients: 40,
    p50_ms: index === 1 ? null : 700 + index * 20,
    p90_ms: index === 1 ? null : 1900,
    p95_ms: index === 1 ? null : 4000,
    p99_ms: index === 1 ? null : 9000,
  }));
  return { ...latency, granularity: params.get('granularity'), series };
}
function ruleTest(rule: Row) {
  const unit = units[String(rule.metric)] ?? 'percent';
  const highest = unit === 'percent' ? 2.4 : unit === 'seconds' ? 412 : 1300;
  const count = Number(rule.threshold) > highest ? 0 : Number(rule.threshold) < 1 ? 9 : 1;
  return {
    object: 'alert_rule_test',
    metric: rule.metric,
    threshold: rule.threshold,
    unit,
    start_date: ago(7 * 1440),
    end_date: ago(0),
    alert_count: count,
    alerts: Array.from({ length: count }, (_, index) => ({
      triggered_at: ago(900 * (index + 1)),
      resolved_at: ago(900 * (index + 1) - 70),
      highest_value: highest,
      message: 'The limit was reached.',
    })),
    highest_value: highest,
    highest_at: ago(900),
    note:
      rule.metric === 'queue_depth'
        ? 'Flare keeps no history of this value, so this is an estimate.'
        : null,
  };
}
function timeseries(params: URLSearchParams) {
  const hourly = params.get('granularity') === 'hourly';
  const start = new Date(params.get('start_date')!);
  const step = hourly ? 3600000 : 86400000;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: params.get('timezone') ?? 'UTC',
  }).format(new Date());
  const end = hourly ? Date.now() : Date.parse(today);
  const scale =
    (params.get('domain_id') === otherDomain ? 0 : hourly ? 8 : 180) *
    (params.get('domain_id') ? 0.5 : 1);
  const rows: ReturnType<typeof counts>[] = [];
  const data: Row[] = [];
  for (let at = start.getTime(), index = 0; at <= end; at += step, index++) {
    const row = counts(scale, index);
    const iso = new Date(at).toISOString();
    const period = hourly ? iso : iso.slice(0, 10);
    rows.push(row);
    if (params.get('by') === 'provider')
      for (const provider of params.get('provider')!.split(','))
        data.push({ period, provider, ...withRates(row) });
    else data.push({ period, ...withRates(row) });
  }
  const totals = rows.reduce(
    (sum, row) =>
      Object.fromEntries(
        Object.entries(sum).map(([key, value]) => [key, value + row[key as keyof typeof row]]),
      ) as ReturnType<typeof counts>,
    counts(0, 0),
  );
  return {
    object: 'metrics_timeseries',
    start_date: start.toISOString(),
    end_date: new Date().toISOString(),
    timezone: params.get('timezone'),
    dimensions: ['period'],
    granularity: hourly ? 'hourly' : 'daily',
    totals: withRates(totals),
    data,
  };
}
const latency = {
  object: 'metrics_latency',
  measures: 'queued_to_accepted',
  totals: { recipients: 3614, p50_ms: 812, p90_ms: 2400, p95_ms: 4100, p99_ms: 61000 },
  data: [
    ['gmail.com', 2210, 640, 1300, 1900, 4200],
    ['outlook.com', 890, 1250, 3900, 6100, 64000],
    ['yahoo.com', 402, 980, 2600, 4400, 18000],
    ['a-very-long-corporate-domain-name.example', 112, 2100, 61000, 188000, 420000],
  ].map(([provider, recipients, p50_ms, p90_ms, p95_ms, p99_ms]) => ({
    provider,
    recipients,
    p50_ms,
    p90_ms,
    p95_ms,
    p99_ms,
  })),
};
const breakdown = () =>
  list(
    latency.data.map(({ provider, recipients }) => {
      const sent = Number(recipients);
      return { provider, ...withRates({ ...counts(0, 0), received: sent, sent, delivered: sent }) };
    }),
  );
const bounces = {
  object: 'metrics_bounces',
  totals: { bounced: 64 },
  data: [
    {
      type: 'Permanent',
      code: '5.1.1',
      meaning: 'The mailbox does not exist. Remove the address.',
      message:
        "550-5.1.1 The email account that you tried to reach does not exist. Please try double-checking the recipient's email address for typos or unnecessary spaces.",
      providers: ['gmail.com', 'outlook.com'],
      count: 48,
      share: 75,
    },
    {
      type: 'Transient',
      code: '4.2.2',
      meaning: 'The mailbox is full. Try again later.',
      message: '452 4.2.2 The email account that you tried to reach is over quota.',
      providers: ['gmail.com'],
      count: 13,
      share: 20.31,
    },
    {
      type: 'Undetermined',
      code: null,
      meaning: 'The receiving server gave no standard reason code.',
      message: 'Message rejected',
      providers: ['yahoo.com'],
      count: 3,
      share: 4.69,
    },
  ],
};
const links = {
  object: 'metrics_links',
  data: [
    {
      link: 'https://app.acme.test/orders/track?utm_source=email',
      clicked: 412,
      unique_clicked: 301,
    },
    { link: 'https://acme.test/help/returns', clicked: 88, unique_clicked: 71 },
  ],
};
const deliverability = {
  object: 'deliverability_health',
  status: 'act',
  summary: 'Something needs your attention now. Start with the domains marked `act`.',
  window_days: 7,
  account: { sending_state: 'approved', reason: null },
  thresholds: {
    complaint_rate: { watch: 0.1, act: 0.3 },
    bounce_rate: { watch: 2, act: 5 },
  },
  domains: [
    {
      status: 'watch',
      summary: '2.4% of emails bounced (keep it under 2%, never reach 5%).',
      next_steps: [
        'Check new addresses when people sign up, and open GET /metrics/bounces to see why addresses bounce.',
      ],
      sent: 3614,
      delivered: 3527,
      bounce_rate: 2.4,
      complaint_rate: 0.08,
      domain_id: platformIds.domain,
      domain_name: 'mail.acme.test',
      providers: [
        {
          provider: 'gmail.com',
          status: 'watch',
          summary: '3.1% of emails bounced (keep it under 2%, never reach 5%).',
          next_steps: [],
          sent: 2210,
          delivered: 2141,
          bounce_rate: 3.1,
          complaint_rate: 0.09,
        },
        {
          provider: 'outlook.com',
          status: 'healthy',
          summary:
            '0.9% of emails bounced and 0.05% were marked as spam. Both are within what Gmail and Yahoo accept.',
          next_steps: [],
          sent: 890,
          delivered: 882,
          bounce_rate: 0.9,
          complaint_rate: 0.05,
        },
      ],
    },
    {
      status: 'act',
      summary: 'The domain is not verified, so it cannot send yet.',
      next_steps: ['Add the DNS records shown by GET /domains/{id}, then verify the domain.'],
      sent: 0,
      delivered: 0,
      bounce_rate: 0,
      complaint_rate: 0,
      domain_id: otherDomain,
      domain_name: 'news.acme.test',
      providers: [],
    },
  ],
};
const usage = () => ({
  object: 'usage',
  emails: {
    daily: {
      used: 612,
      limit: 1000,
      sent: 600,
      received: 12,
      resets_at: ago(-300),
      remaining: 400,
      window: 'rolling_24_hours',
    },
    monthly: { used: 29310, limit: 31000, sent: 29100, received: 210, resets_at: ago(-14400) },
    per_minute_limit: 60,
    sending_state: 'approved',
  },
  contacts: { used: 1840, limit: null },
  segments: { used: 4, limit: null },
  broadcasts: { used: 11, limit: null },
  ai_credits: { used: 0, limit: null, next_increase_at: null },
  automation_runs: { used: 93, limit: null, resets_at: ago(-14400) },
  domains: { used: 2, limit: null },
  rate_limit: { limit: 10, duration: '1000ms' },
});
const actors = [
  { type: 'system', id: null, name: 'Flare' },
  { type: 'person', id: platformIds.rule, name: 'Ana Tester' },
  { type: 'api_key', id: platformIds.testEmail, name: 'Production key' },
  { type: 'automation', id: platformIds.domain, name: 'Welcome series' },
  { type: 'system', id: null, name: 'The contact' },
];
const activity = (types: string) => {
  const events: [string, string, string][] = [
    ['email.delivered', 'Your receipt from Acme', 'sam@gmail.com'],
    ['email.bounced', 'Your order has shipped', 'nobody@gmail.com'],
    ['email.opened', 'Your receipt from Acme', 'lee@outlook.com'],
    ['email.delivery_delayed', 'Reset your password', 'kim@yahoo.com'],
    ['email.sent', 'Reset your password', 'kim@yahoo.com'],
  ];
  return list(
    events
      .filter(([type]) => types === '*' || types.includes('email.*') || types.includes(type))
      .map(([type, subject, to], index) => ({
        id: `00000000-0000-4000-8000-00000000010${index}`,
        type,
        created_at: ago(index * 2),
        actor: actors[index]!,
        data: {
          email_id: platformIds.bouncedEmail,
          from: 'Acme <hello@mail.acme.test>',
          to: [to],
          subject,
          created_at: ago(index * 2 + 1),
        },
      })),
    true,
  );
};

function timeline() {
  const start = Date.now() - 600000;
  const at = (ms: number) => new Date(start + ms).toISOString();
  const server = {
    destination: 'gmail.com',
    host: 'gmail-smtp-in.l.google.com',
    ip: '142.250.102.27',
    tls: 'TLSv1.3',
  };
  const step = (ms: number, name: string, code: number | null, reply: string, took: number) => ({
    at: at(ms),
    type: 'smtp.step',
    summary: `${name} (${server.host}) ${code ?? ''} ${reply}`,
    data: { step: name, code, reply, ms: took, ...server },
  });
  const refusal =
    '550-5.1.1 The email account that you tried to reach does not exist. Please try double-checking the address.';
  return {
    object: 'email_timeline',
    id: platformIds.bouncedEmail,
    status: 'bounced',
    data: [
      {
        at: at(0),
        type: 'email.queued',
        summary: 'Accepted and queued for delivery',
        data: { status: 'queued', scheduled_at: at(0) },
      },
      {
        at: at(140),
        type: 'attempt.started',
        summary: 'Attempt 1 started over direct',
        data: { attempt: 1, transport: 'direct' },
      },
      step(182, 'connect', null, 'Connected to 142.250.102.27:25.', 42),
      step(214, 'greeting', 220, 'mx.google.com ESMTP ready', 32),
      step(246, 'ehlo', 250, 'mx.google.com at your service', 32),
      step(279, 'starttls', 220, '2.0.0 Ready to start TLS', 33),
      step(351, 'tls', null, 'TLSv1.3 TLS13_AES_256_GCM_SHA384', 72),
      step(384, 'mail_from', 250, '2.1.0 OK', 33),
      step(431, 'rcpt_to', 250, '2.1.5 OK', 47),
      step(502, 'rcpt_to', 550, refusal, 71),
      step(536, 'data', 354, 'Go ahead', 34),
      step(912, 'message', 250, '2.0.0 OK gsmtp', 376),
      step(944, 'quit', 221, '2.0.0 closing connection', 32),
      {
        at: at(950),
        type: 'attempt.finished',
        summary: 'Attempt 1: accepted',
        data: { attempt: 1, status: 'accepted', error: null, diagnostics: {} },
      },
      {
        at: at(952),
        type: 'email.bounced',
        summary: `Bounced: ${refusal}`,
        recipient: 'nobody@gmail.com',
        data: {
          bounce: {
            type: 'Permanent',
            subType: 'NoEmail',
            category: 'hard',
            message: refusal,
            diagnosticCode: [`smtp; ${refusal}`],
          },
          classification: 'hard_bounce',
        },
      },
      {
        at: at(955),
        type: 'email.delivered',
        summary: "Accepted by the recipient's mail server",
        recipient: 'sam@gmail.com',
        data: { delivery: { host: server.host, response: '250 2.0.0 OK gsmtp' } },
      },
      {
        at: at(1400),
        type: 'webhook.failed',
        summary: 'Webhook for email.bounced to https://api.acme.test/hooks failed',
        data: {
          event: 'email.bounced',
          endpoint_id: randomUUID(),
          attempts: 8,
          error: 'The endpoint answered 500.',
        },
      },
      {
        at: at(42000),
        type: 'email.opened',
        summary: 'Opened',
        recipient: 'sam@gmail.com',
        data: {
          open: { ipAddress: '66.249.84.1', userAgent: 'GoogleImageProxy', timestamp: at(42000) },
          automated: true,
        },
      },
    ],
  };
}

const testEmails = [
  ['Your code is 482913', 'ada@acme.test', 'delivered', 1],
  ['Welcome to Acme', 'grace@acme.test', 'delivered', 12],
  ['Your order has shipped', 'bounced@resend.dev', 'bounced', 64],
] as const;
const testEmailSummary = (index: number) => {
  const [subject, to, status, minutes] = testEmails[index]!;
  const id = index ? `00000000-0000-4000-8000-0000000000f${index + 1}` : platformIds.testEmail;
  return {
    id,
    message_id: `<${id}@mail.acme.test>`,
    from: 'Acme <hello@mail.acme.test>',
    to: [to],
    cc: null,
    bcc: null,
    reply_to: null,
    subject,
    created_at: ago(minutes),
    scheduled_at: null,
    last_event: status,
    status,
  };
};
const testEmail = () => ({
  ...testEmailSummary(0),
  object: 'test_email',
  headers: { 'X-Entity-Ref-ID': 'signup-482913' },
  html: '<h1 style="font-family:sans-serif">Your code is 482913</h1><p>Enter it within 10 minutes, or <a href="https://app.acme.test/verify?token=abc">verify your address</a>.</p><script>document.title="unsafe"</script>',
  text: 'Your code is 482913. Enter it within 10 minutes.',
  links: [{ url: 'https://app.acme.test/verify?token=abc', text: 'verify your address' }],
  codes: ['482913'],
  attachments: [
    {
      id: '00000000-0000-4000-8000-0000000000f9',
      filename: 'terms.pdf',
      content_type: 'application/pdf',
      size: 18211,
      content_disposition: 'attachment',
    },
  ],
});

const dkim = (key: string) => `v=DKIM1; k=rsa; p=${key.repeat(48)}`;
const initialDomain = () => ({
  id: platformIds.domain,
  name: 'mail.acme.test',
  status: 'partially_failed',
  created_at: ago(90000),
  region: 'us-east-1',
  open_tracking: true,
  click_tracking: true,
  tracking_subdomain: 'track',
  tls: 'opportunistic',
  capabilities: { sending: 'enabled', receiving: 'disabled' },
  object: 'domain',
  custom_return_path: 'send',
  verified_at: ago(80000),
  checked_at: ago(22),
  records: [
    {
      record: 'DKIM',
      name: 'flare1a2b._domainkey.mail',
      host: 'flare1a2b._domainkey.mail.acme.test',
      type: 'TXT',
      ttl: 'Auto',
      status: 'verified',
      value: dkim('MIIBIjAN'),
    },
    {
      record: 'SPF',
      name: 'send.mail',
      host: 'send.mail.acme.test',
      type: 'MX',
      ttl: 'Auto',
      status: 'failed',
      value: 'feedback.flare.test',
      priority: 10,
      found: [],
      problem:
        'The host was entered twice, as send.mail.acme.test.acme.test. Your DNS provider adds acme.test itself, so enter `send.mail` as the host.',
    },
    {
      record: 'SPF',
      name: 'send.mail',
      host: 'send.mail.acme.test',
      type: 'TXT',
      ttl: 'Auto',
      status: 'failed',
      value: 'v=spf1 include:spf.flare.test ~all',
      found: ['v=spf1 include:_spf.google.com ~all'],
      expected: 'v=spf1 include:_spf.google.com include:spf.flare.test ~all',
      change: 'replace',
      problem:
        'The SPF record does not allow our servers. Change it to `v=spf1 include:_spf.google.com include:spf.flare.test ~all`.',
    },
  ] as Row[],
  dmarc: {
    record: 'DMARC',
    name: '_dmarc.mail',
    host: '_dmarc.mail.acme.test',
    type: 'TXT',
    ttl: 'Auto',
    status: 'pending',
    value: 'v=DMARC1; p=none',
    found: [],
    problem:
      'No TXT record exists at _dmarc.mail.acme.test yet. Add it at your DNS provider; changes can take up to 72 hours to appear.',
  },
});
const health = {
  object: 'domain_health',
  domain_id: platformIds.domain,
  name: 'mail.acme.test',
  score: 55,
  checks: { spf: 'fail', dkim: 'pass', dmarc: 'warn', mx: 'pass', return_path: 'fail' },
  findings: [
    {
      id: 'return_path_unreachable',
      severity: 'high',
      title: 'Bounces cannot come back',
      detail:
        'The return path send.mail.acme.test has no mail server, so bounces are lost and some receivers refuse the mail.',
      fix: 'Publish the return path record for send.mail.acme.test.',
    },
    {
      id: 'dmarc_no_reports',
      severity: 'low',
      title: 'DMARC reports go nowhere',
      detail:
        '_dmarc.mail.acme.test has no rua address, so you cannot see who sends as mail.acme.test.',
      fix: 'Add rua=mailto:dmarc@mail.acme.test.',
    },
  ],
  reputation: {
    status: 'warning',
    period_days: 30,
    sent: 14210,
    delivered: 13869,
    bounced: 341,
    complained: 9,
    bounce_rate: 0.024,
    complaint_rate: 0.00065,
    thresholds: {
      bounce_rate: { warning: 0.02, critical: 0.05 },
      complaint_rate: { warning: 0.001, critical: 0.003 },
    },
  },
};
const units: Record<string, string> = { delivery_latency: 'seconds', queue_depth: 'count' };
const initialRules = (): Row[] => [
  {
    id: platformIds.rule,
    name: 'Bounces are high',
    metric: 'bounce_rate',
    threshold: 2,
    window_minutes: 60,
    minimum_sent: 100,
    emails: ['ops@acme.test'],
    enabled: true,
    last_value: 2.4,
    evaluated_at: ago(0.5),
    created_at: ago(40000),
    object: 'alert_rule',
    unit: 'percent',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Slow delivery',
    metric: 'delivery_latency',
    threshold: 300,
    window_minutes: 90,
    minimum_sent: 100,
    emails: [],
    enabled: false,
    last_value: null,
    evaluated_at: null,
    created_at: ago(30000),
    object: 'alert_rule',
    unit: 'seconds',
  },
];
const alerts = (status: string | null) =>
  list([
    {
      id: randomUUID(),
      kind: 'bounce_rate',
      status,
      message:
        status === 'open'
          ? 'Bounce rate is 2.4%, at or above the limit of 2%.'
          : 'Delivery latency (p95) is 412 s, at or above the limit of 300 s.',
      resource_id: platformIds.rule,
      rule_id: platformIds.rule,
      details: {},
      created_at: ago(status === 'open' ? 18 : 3000),
      resolved_at: status === 'open' ? null : ago(2900),
    },
  ]);

export function platformFixture() {
  const refuse = (statusCode: number, name: string, message: string, hint?: string) =>
    [{ statusCode, name, message, ...(hint && { hint }) }, statusCode] as const;
  let domain = initialDomain();
  let rules = initialRules();
  let cleared = false;
  let settings: Row = {
    object: 'settings',
    delivery_mode: 'capture',
    redirect_to: null,
    store_content: true,
    content_retention_days: null,
    ...writableSettings,
    ...settingsFacts,
  };
  return (
    method: string,
    path: string,
    params: URLSearchParams,
    body: Row,
    viewer: boolean,
  ): readonly [unknown, number?] => {
    const [, section, id, action] = path.split('/');
    const rule = section === 'alerts' && rules.find((item) => item.id === action);
    if (path === '/alerts/rules/test') return [ruleTest(body)];
    if (rule && path === `/alerts/rules/${rule.id}/test`) return [ruleTest({ ...rule, ...body })];
    if (method !== 'GET' && viewer)
      return refuse(403, 'invalid_access', 'Your role can read but not change this.');
    if (path === '/metrics/timeseries') return [timeseries(params)];
    if (path === '/metrics/latency') return [speeds(params)];
    if (path === '/metrics') return [overview(params)];
    if (path === '/metrics/heatmap') return [heatmap(params)];
    if (path === '/metrics/destinations') return [heldBack];
    if (path === '/metrics/breakdown') return [breakdown()];
    if (path === '/metrics/bounces') return [bounces];
    if (path === '/metrics/links') return [links];
    if (path === '/health/deliverability') return [deliverability];
    if (path === '/usage') return [usage()];
    if (path === '/activity') return [activity(params.get('types') ?? '*')];
    if (path === `/emails/${platformIds.bouncedEmail}/timeline`) return [timeline()];
    if (path === '/settings') {
      if (method === 'PATCH') {
        if (body.redirect_to === 'nobody@invalid.test')
          return refuse(
            422,
            'validation_error',
            'Invalid `redirect_to` field.',
            'Use an address you read.',
          );
        if (/@unverified\./.test(String(body.default_from)))
          return refuse(
            422,
            'validation_error',
            'The `unverified.example.test` domain is not verified.',
          );
        settings = { ...settings, ...body };
      }
      return [settings];
    }
    if (path === '/test-inbox') {
      if (method === 'DELETE') {
        cleared = true;
        return [{ object: 'test_inbox', deleted: true, count: testEmails.length }];
      }
      const matching = testEmails
        .map((_, index) => testEmailSummary(index))
        .filter(
          (email) =>
            !cleared &&
            (!params.get('to') || email.to[0] === params.get('to')) &&
            email.subject.toLowerCase().includes((params.get('subject') ?? '').toLowerCase()),
        );
      return [
        params.get('after')
          ? list(matching.slice(2))
          : list(matching.slice(0, 2), matching.length > 2),
      ];
    }
    if (path === `/test-inbox/${platformIds.testEmail}`) return [testEmail()];
    if (section === 'domains' && id === platformIds.domain) {
      if (action === 'health') return [health];
      if (action === 'verify')
        domain = {
          ...domain,
          status: 'verified',
          checked_at: ago(0),
          records: domain.records.map(({ found: _found, problem: _problem, ...record }) => ({
            ...record,
            status: 'verified',
          })),
        };
      if (action === 'dkim') {
        const key = {
          ...domain.records[0]!,
          name: 'flare9z8y._domainkey.mail',
          host: 'flare9z8y._domainkey.mail.acme.test',
          value: dkim('QIDAQABx'),
          status: 'pending',
          found: [],
          problem: 'No TXT record exists at flare9z8y._domainkey.mail.acme.test yet.',
        };
        domain = {
          ...domain,
          records: [...domain.records, key],
          ...{
            dkim_rotation: {
              status: 'pending',
              selector: 'flare9z8y',
              current_selector: 'flare1a2b',
            },
          },
        };
      }
      return [domain];
    }
    if (path === '/alerts') return [alerts(params.get('status'))];
    if (path === '/alerts/rules') {
      if (method === 'POST') {
        const metric = String(body.metric);
        const rule = {
          ...body,
          id: randomUUID(),
          name: body.name ?? metric.replaceAll('_', ' '),
          window_minutes: body.window_minutes ?? 60,
          minimum_sent: body.minimum_sent ?? 100,
          last_value: null,
          evaluated_at: null,
          created_at: ago(0),
          object: 'alert_rule',
          unit: units[metric] ?? 'percent',
        };
        rules = [rule, ...rules];
        return [rule, 201];
      }
      return [list(rules)];
    }
    if (rule && method === 'PATCH') {
      if (Number(body.window_minutes) < 5)
        return refuse(422, 'validation_error', 'The `window_minutes` must be between 5 and 1440.');
      Object.assign(rule, body);
      return [rule];
    }
    if (rule && method === 'DELETE') {
      rules = rules.filter((item) => item !== rule);
      return [{ object: 'alert_rule', id: action, deleted: true }];
    }
    return refuse(404, 'not_found', 'Not found');
  };
}

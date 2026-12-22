export type Counts = {
  recipients: number;
  pending: number;
  failed: number;
  queued: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
};
export type VersionResult = Counts & { name: string; winner: boolean; unsubscribed: number };
export type ActivityUnit = 'minute' | 'hour' | 'day';
export type Moment = {
  at: string;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
};
export type Statistics = Counts & {
  skipped: number;
  canceled: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  reasons: { reason: string; count: number }[];
  variants: VersionResult[];
  rest?: Counts | null;
  activity?: { unit: ActivityUnit | null; data: Moment[] };
};
export type BasicStats = {
  recipients: { status: string; count: number }[];
  messages: { status: string; count: number }[];
  events: { type: string; count: number }[];
};
export type Progress = {
  status: string;
  error?: string | null;
  results?: Counts | null;
  stats?: BasicStats;
};

export function campaignStatus(campaign: Progress) {
  const count = (status: string) =>
    campaign.stats?.recipients.find((row) => row.status === status)?.count ?? 0;
  const failed = campaign.results?.failed ?? count('failed');
  const queued = campaign.results?.queued ?? count('queued');
  if (campaign.status === 'sent' && failed > 0 && queued === 0)
    return { label: 'Failed', tone: 'failed' };
  if (['scheduled', 'sending'].includes(campaign.status) && campaign.error)
    return { label: 'Waiting', tone: 'pending' };
  const known: Record<string, { label: string; tone: string }> = {
    draft: { label: 'Draft', tone: 'draft' },
    scheduled: { label: 'Scheduled', tone: 'scheduled' },
    sending: { label: 'Sending', tone: 'accepted' },
    queued: { label: 'Sending', tone: 'accepted' },
    waiting: { label: 'Waiting', tone: 'pending' },
    sent: { label: 'Sent', tone: 'sent' },
    canceled: { label: 'Cancelled', tone: 'canceled' },
  };
  return known[campaign.status] ?? { label: campaign.status, tone: '' };
}

export const reached = (counts: { delivered: number }) => counts.delivered;

export function percent(part: number, whole: number) {
  if (!whole) return '—';
  const share = Math.min(100, (part / whole) * 100);
  return `${share.toLocaleString(undefined, { maximumFractionDigits: share < 10 ? 1 : 0 })}%`;
}

export function basicCounts(stats: BasicStats): Statistics {
  const total = (rows: { count: number }[]) => rows.reduce((sum, row) => sum + row.count, 0);
  const recipient = (status: string) =>
    stats.recipients.find((row) => row.status === status)?.count ?? 0;
  const event = (type: string) => stats.events.find((row) => row.type === type)?.count ?? 0;
  const bounced = event('bounced');
  const unsent = ['queued', 'scheduled', 'held', 'failed', 'canceled', 'suppressed'];
  const sent = total(stats.messages.filter((row) => !unsent.includes(row.status)));
  return {
    recipients: total(stats.recipients),
    pending: recipient('pending'),
    queued: recipient('queued'),
    skipped: recipient('skipped'),
    failed: recipient('failed'),
    canceled: recipient('canceled'),
    sent,
    delivered: Math.max(0, sent - bounced),
    opened: event('opened'),
    clicked: event('clicked'),
    bounced,
    complained: event('complained'),
    unsubscribed: event('unsubscribed'),
    reasons: [],
    variants: [],
  };
}

const steps: Record<ActivityUnit, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000 };
export function withoutGaps(unit: ActivityUnit, data: Moment[]): Moment[] {
  if (!data.length) return [];
  const known = new Map(data.map((row) => [Date.parse(row.at), row]));
  const first = Date.parse(data[0]!.at);
  const last = Date.parse(data.at(-1)!.at);
  const length = Math.min(400, Math.round((last - first) / steps[unit]) + 1);
  return Array.from({ length }, (_, index) => {
    const at = first + index * steps[unit];
    return (
      known.get(at) ?? {
        at: new Date(at).toISOString(),
        delivered: 0,
        opened: 0,
        clicked: 0,
        unsubscribed: 0,
      }
    );
  });
}

export const outcomes: Record<string, { label: string; tone: string }> = {
  pending: { label: 'Waiting', tone: 'pending' },
  sent: { label: 'Sent', tone: 'sent' },
  delivered: { label: 'Delivered', tone: 'delivered' },
  opened: { label: 'Opened', tone: 'delivered' },
  clicked: { label: 'Clicked', tone: 'delivered' },
  bounced: { label: 'Bounced', tone: 'bounced' },
  complained: { label: 'Marked as spam', tone: 'complained' },
  unsubscribed: { label: 'Unsubscribed', tone: 'pending' },
  skipped: { label: 'Skipped', tone: '' },
  suppressed: { label: 'Blocked address', tone: '' },
  failed: { label: 'Failed', tone: 'failed' },
  canceled: { label: 'Cancelled', tone: '' },
};

export const waitUnits = { minutes: 60, hours: 3600, days: 86400 };
export type WaitUnit = keyof typeof waitUnits;
export type SavedVersion = {
  name: string;
  subject: string;
  html?: string;
  text?: string;
  weight?: number;
};
export type AbVersion = Partial<SavedVersion> & {
  subject: string;
  template_id?: string;
  variables?: Record<string, unknown>;
  design?: Record<string, unknown> | null;
};
export type AbDraft = {
  first?: SavedVersion;
  others: AbVersion[];
  even?: boolean;
  percent: number;
  metric: 'open' | 'click';
  wait: number;
  unit: WaitUnit;
};
export const newAbTest: AbDraft = {
  others: [{ subject: '' }],
  percent: 20,
  metric: 'open',
  wait: 4,
  unit: 'hours',
};
export function versionNames(test: AbDraft) {
  const versions = [test.first, ...test.others];
  const free = [...'ABCDE'].filter((letter) => !versions.some((item) => item?.name === letter));
  return versions.map((version) => version?.name ?? free.shift()!);
}
export const waitSeconds = (test: AbDraft) => Math.round(test.wait * waitUnits[test.unit]);

export type SavedAbTest = {
  variants: SavedVersion[];
  test_percent: number | null;
  winner_metric: 'open' | 'click' | null;
  decide_after_seconds: number | null;
};
const fieldsIn = (source = '') =>
  [...source.matchAll(/\{\{\{?\s*(\w+)/g)].map((match) => match[1]!);
export function readAbTest(
  saved: Partial<SavedAbTest>,
  variables: Record<string, unknown> = {},
): AbDraft | undefined {
  if (!saved.variants?.length) return undefined;
  const [first, ...others] = saved.variants;
  const seconds = saved.decide_after_seconds ?? 4 * 3600;
  const unit: WaitUnit =
    seconds % 86400 === 0 ? 'days' : seconds % 3600 === 0 ? 'hours' : 'minutes';
  return {
    first,
    others: others.map((version) => {
      const names = [version.subject, version.html, version.text].flatMap(fieldsIn);
      const own = Object.entries(variables).filter(([name]) => names.includes(name));
      return { ...version, ...(own.length ? { variables: Object.fromEntries(own) } : {}) };
    }),
    ...(saved.test_percent == null ? { even: true } : {}),
    percent: saved.test_percent ?? 20,
    metric: saved.winner_metric ?? 'open',
    wait: seconds / waitUnits[unit],
    unit,
  };
}
export type MainEmail = { subject: string; subjectChanged: boolean; bodyChanged: boolean };
export const firstSubject = (test: AbDraft, main: MainEmail) =>
  test.first && !main.subjectChanged ? test.first.subject : main.subject;
export function saveAbTest(test: AbDraft | undefined, main: MainEmail): Partial<SavedAbTest> {
  if (!test) return { variants: [] };
  const names = versionNames(test);
  const save = (version: AbVersion, index: number): SavedVersion => ({
    name: names[index]!,
    subject: version.subject.trim(),
    ...(version.html ? { html: version.html } : {}),
    ...(version.html && version.text ? { text: version.text } : {}),
    ...(version.weight ? { weight: version.weight } : {}),
  });
  const { name, weight, html, text } = test.first ?? {};
  const first = {
    name,
    weight,
    subject: firstSubject(test, main),
    ...(main.bodyChanged ? {} : { html, text }),
  };
  return {
    variants: [first, ...test.others].map(save),
    test_percent: test.even ? null : test.percent,
    winner_metric: test.even ? null : test.metric,
    decide_after_seconds: test.even ? null : waitSeconds(test),
  };
}
type Design = Record<string, unknown>;
export function versionVariables(
  test: AbDraft,
  main: { subject: string; design: Design | null; variables: Record<string, unknown> },
  render: (design: Design, subject: string) => { variables: Record<string, unknown> },
): Record<string, unknown> {
  const used = (design: Design | null | undefined, subject: string) =>
    design ? render(design, subject).variables : {};
  return Object.assign(
    {},
    ...test.others.map((item) => (item.html || !main.design ? item.variables : {})),
    ...test.others.map((item) => used(item.design, item.subject)),
    ...[main, ...test.others].map((item) => used(main.design, item.subject)),
    main.variables,
  );
}
export function testGroups(eligible: number, percent: number, versions: number) {
  const tested = Math.ceil((eligible * percent) / 100);
  return { tested, each: Math.floor(tested / versions), rest: eligible - tested };
}

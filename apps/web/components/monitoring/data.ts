import { clock, dayStart, hourStart } from '../side-panel/sections/numbers';

export type Counted = {
  received: number;
  sent: number;
  delivered: number;
  delivery_delayed: number;
  failed: number;
  suppressed: number;
  bounced: number;
  complained: number;
  unique_opened: number;
  unique_clicked: number;
  delivery_rate: number;
  open_rate: number;
  click_rate: number;
  bounce_rate: number;
  complaint_rate: number;
};
export type VolumeRow = Counted & { period: string };
export type Volume = { totals: Counted; data: VolumeRow[] };
export type ProviderRow = Counted & { provider: string };
export type ProviderVolume = { data: (ProviderRow & { period: string })[] };
export type Latency = {
  totals: { recipients: number; p50_ms: number | null; p95_ms: number | null } | null;
  data: { provider: string; recipients: number; p50_ms: number; p95_ms: number }[];
  series?: SpeedPoint[];
};
type SpeedPoint = { period: string; p50_ms: number | null; p95_ms: number | null };
export const measured = (series: SpeedPoint[] = []) =>
  series.flatMap(({ period, p50_ms, p95_ms }) =>
    p50_ms === null || p95_ms === null ? [] : [{ period, p50_ms, p95_ms }],
  );
export type Listed<T> = { data: T[]; has_more?: boolean };

const day = 86400000;
const two = (value: number) => String(value).padStart(2, '0');

export const periods = [
  ['1', 'Last 24 hours'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
] as const;
export type Days = (typeof periods)[number][0];

export const localDay = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function reportRange(days: Days, now: Date) {
  return days === '1'
    ? { start_date: hourStart(now, 23).toISOString(), granularity: 'hourly', timezone: zone() }
    : {
        start_date: localDay(dayStart(now, Number(days) - 1)),
        granularity: 'daily',
        timezone: zone(),
      };
}
export const isHour = (period: string) => period.length > 10;
const shortDay = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const longDay = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function periodLabel(period: string) {
  return isHour(period) ? two(new Date(period).getHours()) : shortDay.format(new Date(period));
}

export function periodTitle(period: string, now: Date) {
  if (!isHour(period)) return longDay.format(new Date(period));
  const at = new Date(period);
  const name =
    at >= dayStart(now)
      ? 'Today'
      : at >= dayStart(now, 1)
        ? 'Yesterday'
        : at.toLocaleDateString('en-US', { weekday: 'long' });
  return `${name}, ${clock(at)} to ${clock(new Date(at.getTime() + day / 24))}`;
}

export const errorsOf = ({ bounced, failed }: Pick<Counted, 'bounced' | 'failed'>) =>
  bounced + failed;
export const fineOf = ({ sent, bounced }: Pick<Counted, 'sent' | 'bounced'>) =>
  Math.max(0, sent - bounced);
export const tryingOf = ({
  sent,
  delivered,
  bounced,
}: Pick<Counted, 'sent' | 'delivered' | 'bounced'>) => Math.max(0, sent - delivered - bounced);

export const confirmed = ({ delivered, bounced }: Pick<Counted, 'delivered' | 'bounced'>) =>
  delivered + bounced > 0;

export type Overview = {
  previous: { totals: Counted };
  change: Partial<Record<keyof Counted, number | null>>;
};
export const beforeName = (days: Days) =>
  days === '1' ? 'the 24 hours before' : `the ${days} days before`;
export function changeOf(overview: Overview | undefined, key: keyof Counted) {
  if (!overview?.previous.totals.sent) return undefined;
  return overview.change[key] ?? undefined;
}

export const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const longWeekdays = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
export const hours = Array.from({ length: 24 }, (_, hour) => two(hour));

export type Heatmap = {
  total: number;
  busiest: { weekday: number; hour: number; count: number } | null;
  data: { weekday: number; hour: number; count: number }[];
};
export function heatGrid(cells: Heatmap['data']) {
  const grid = weekdays.map(() => hours.map(() => 0));
  for (const { weekday, hour, count } of cells) grid[weekday - 1]![hour] = count;
  return grid;
}
export function busiestText(most: string, busiest: Heatmap['busiest']) {
  if (!busiest) return undefined;
  const { weekday, hour } = busiest;
  return `${most} on ${longWeekdays[weekday - 1]}, ${hours[hour]}:00 to ${two(hour + 1)}:00.`;
}

export type HeldBack = {
  provider: string;
  recipients: number;
  deferred: number;
  waiting: number;
  deferral_rate: number;
  usual_reason: {
    code: string | null;
    meaning: string;
    message: string | null;
    count: number;
  } | null;
};
export const holdsBack = (rows: HeldBack[]) =>
  rows
    .filter(({ deferred }) => deferred > 0)
    .toSorted((a, b) => b.waiting - a.waiting || b.deferral_rate - a.deferral_rate);

export type Destination = {
  name: string;
  others: number;
  sent: number;
  delivered: number;
  bounced: number;
  median: number | null;
  slowest: number | null;
};
export type DestinationOrder = 'sent' | 'delivered' | 'median' | 'slowest';

export function destinations(rows: ProviderRow[], latency: Latency['data']): Destination[] {
  const speeds = new Map(latency.map((row) => [row.provider, row]));
  return rows
    .filter(({ sent }) => sent > 0)
    .map(({ provider, sent, delivered, bounced }) => ({
      name: provider,
      others: 0,
      ...{ sent, delivered, bounced },
      median: speeds.get(provider)?.p50_ms ?? null,
      slowest: speeds.get(provider)?.p95_ms ?? null,
    }));
}

const deliveredShare = ({ sent, delivered }: Destination) => (sent ? delivered / sent : 0);
export function ordered(rows: Destination[], by: DestinationOrder, ascending: boolean) {
  const value = (row: Destination) => (by === 'delivered' ? deliveredShare(row) : (row[by] ?? -1));
  return rows.toSorted(
    (a, b) => (ascending ? 1 : -1) * (value(a) - value(b)) || a.name.localeCompare(b.name),
  );
}

export function foldRest(rows: Destination[], shown: number): Destination[] {
  if (rows.length <= shown + 1) return rows;
  const rest = rows.slice(shown);
  const sum = (key: 'sent' | 'delivered' | 'bounced') =>
    rest.reduce((total, row) => total + row[key], 0);
  return [
    ...rows.slice(0, shown),
    {
      name: `${rest.length} more`,
      others: rest.length,
      sent: sum('sent'),
      delivered: sum('delivered'),
      bounced: sum('bounced'),
      median: null,
      slowest: null,
    },
  ];
}

export const bounceLimit = 2;
export function destinationHealth({ sent, bounced, slowest }: Destination, slowFrom: number) {
  if (sent && (bounced / sent) * 100 >= bounceLimit)
    return { tone: 'red', text: 'Bouncing' } as const;
  if (slowest !== null && slowest >= slowFrom) return { tone: 'amber', text: 'Slow' } as const;
  return { tone: 'sage', text: 'Healthy' } as const;
}

export type Mark = 'none' | 'good' | 'watch' | 'bad';
export function markOf(row: Pick<Counted, 'sent' | 'bounced' | 'failed' | 'delivery_delayed'>) {
  const tried = row.sent + row.failed;
  if (!tried) return 'none';
  const wrong = errorsOf(row) / tried;
  if (wrong >= 0.05) return 'bad';
  return wrong > 0 || row.delivery_delayed > 0 ? 'watch' : 'good';
}
const mostMarks = 30;
export const daysPerMark = (columns: number) => Math.ceil(columns / mostMarks);
export function strips(rows: ProviderVolume['data'], columns: string[]) {
  const size = daysPerMark(columns.length);
  const places = new Map(
    columns.map((period, index) => [Date.parse(period), Math.floor(index / size)]),
  );
  const empty = () =>
    Array.from({ length: Math.ceil(columns.length / size) }, () => ({
      ...{ sent: 0, bounced: 0, failed: 0, delivery_delayed: 0 },
    }));
  const found = new Map<string, ReturnType<typeof empty>>();
  for (const row of rows) {
    const cell = places.get(Date.parse(row.period));
    if (cell === undefined) continue;
    const sums = found.get(row.provider) ?? empty();
    for (const key of ['sent', 'bounced', 'failed', 'delivery_delayed'] as const)
      sums[cell]![key] += row[key];
    found.set(row.provider, sums);
  }
  return new Map([...found].map(([name, sums]) => [name, sums.map(markOf)]));
}
export function stripText(marks: Mark[], noun: string) {
  const count = (mark: Mark) => marks.filter((item) => item === mark).length;
  const parts = [
    [count('good'), 'good'],
    [count('watch'), 'with delays or a few errors'],
    [count('bad'), 'with many errors'],
    [count('none'), 'without email'],
  ] as const;
  return `${marks.length} ${noun}: ${parts
    .filter(([amount]) => amount)
    .map(([amount, text]) => `${amount} ${text}`)
    .join(', ')}`;
}

const speedTicks = [1, 10, 100, 1000, 10000, 60000, 600000, 3600000, 36000000, 360000000];
export function speedScale(rows: { p50_ms: number; p95_ms: number }[]) {
  const low = Math.min(...rows.map(({ p50_ms }) => p50_ms));
  const high = Math.max(...rows.map(({ p95_ms }) => p95_ms));
  const last = speedTicks.length - 1;
  const first = Math.max(
    0,
    speedTicks.findLastIndex((tick) => tick <= low),
  );
  const reach = speedTicks.findIndex((tick) => tick >= high);
  const end = Math.max(first + 1, reach < 0 ? last : reach);
  const ticks = speedTicks.slice(first, end + 1);
  const [from, to] = [Math.log(ticks[0]!), Math.log(ticks.at(-1)!)];
  const share = (value: number) =>
    Math.min(1, Math.max(0, (Math.log(Math.max(1, value)) - from) / (to - from)));
  return { ticks, share };
}

export type Volume = {
  period: string;
  sent: number;
  bounced: number;
  delivered: number;
  failed: number;
  suppressed: number;
  unique_opened: number;
  unsubscribed: number;
};
export type Series = { totals: Volume; data: Volume[] };
export type Bucket = { at: Date; value: number };

const hour = 3600000;
const day = 24 * hour;

export const whole = (value: number) =>
  value < 100000
    ? value.toLocaleString()
    : value.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export const plural = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString()} ${value === 1 ? one : many}`;

export const upTo = (length: number, more: boolean) =>
  `${length.toLocaleString()}${more ? '+' : ''}`;

export function share(part: number, total: number) {
  if (!total) return '—';
  const value = (part / total) * 100;
  if (value > 0 && value < 0.1) return '<0.1%';
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

export function ago(value: string, now = Date.now()) {
  const passed = Math.max(0, now - Date.parse(value));
  if (passed < 60000) return 'now';
  if (passed < hour) return `${Math.floor(passed / 60000)}m`;
  if (passed < day) return `${Math.floor(passed / hour)}h`;
  if (passed < 14 * day) return `${Math.floor(passed / day)}d`;
  if (passed < 365 * day) return `${Math.floor(passed / (7 * day))}w`;
  return `${Math.floor(passed / (365 * day))}y`;
}

export const newestFirst = <T extends { updated_at?: string }>(rows: T[]) =>
  rows.toSorted((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));

export const edited = (row: { updated_at?: string }, now?: number) =>
  row.updated_at ? `edited ${ago(row.updated_at, now)}` : undefined;

export const clock = (at: Date) =>
  at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate());

export function when(value: string, now = new Date()) {
  const at = new Date(value);
  const days = Math.round((midnight(at).getTime() - midnight(now).getTime()) / day);
  const name =
    days === 0
      ? 'Today'
      : days > 0 && days < 7
        ? at.toLocaleDateString(undefined, { weekday: 'short' })
        : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${name} ${clock(at)}`;
}

export function hourStart(now: Date, hoursBack = 0) {
  const start = new Date(now.getTime() - hoursBack * hour);
  start.setMinutes(0, 0, 0);
  return start;
}

export function dayStart(now: Date, daysBack = 0) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
}

const sentSince = (rows: Volume[], from: Date, to: Date) =>
  rows.reduce((sum, row) => {
    const at = Date.parse(row.period);
    return at >= from.getTime() && at < to.getTime() ? sum + row.sent : sum;
  }, 0);

export function lastHours(rows: Volume[], now: Date): Bucket[] {
  return Array.from({ length: 24 }, (_, index) => {
    const at = hourStart(now, 23 - index);
    return { at, value: sentSince(rows, at, new Date(at.getTime() + hour)) };
  });
}

export const sentToday = (rows: Volume[], now: Date) =>
  sentSince(rows, dayStart(now), new Date(now.getTime() + hour));

export function busiest(values: number[]) {
  const top = Math.max(0, ...values);
  return top ? values.indexOf(top) : -1;
}

export function weekGrid(rows: Volume[], now: Date): Bucket[][] {
  const grid = Array.from({ length: 7 }, (_, index) => {
    const start = dayStart(now, 6 - index);
    return Array.from({ length: 24 }, (_, at) => ({
      at: new Date(start.getFullYear(), start.getMonth(), start.getDate(), at),
      value: 0,
    }));
  });
  const first = dayStart(now, 6);
  for (const row of rows) {
    const at = new Date(row.period);
    const index = Math.round((midnight(at).getTime() - first.getTime()) / day);
    const cell = grid[index]?.[at.getHours()];
    if (cell) cell.value += row.sent;
  }
  return grid;
}

export const level = (value: number, top: number) =>
  value > 0 && top > 0 ? Math.max(1, Math.ceil((value / top) * 4)) : 0;

export function gettingWorse(values: number[], higherIsBetter: boolean) {
  if (values.length < 2) return false;
  const change = values.at(-1)! - values[0]!;
  return higherIsBetter ? change < 0 : change > 0;
}

export function daily<T>(rows: T[], part: (row: T) => number, total: (row: T) => number) {
  return rows.filter((row) => total(row) > 0).map((row) => part(row) / total(row));
}

export function outcomes({ sent, bounced, failed, suppressed, unique_opened }: Volume) {
  const delivered = Math.max(0, sent - bounced);
  const opened = Math.min(delivered, unique_opened);
  return { delivered, opened, unopened: delivered - opened, bounced, failed: failed + suppressed };
}

export type Step = {
  id: string;
  type: string;
  name?: string;
  next?: string | null;
  then?: string | null;
  else?: string | null;
};
export type Definition = { trigger?: string; entry?: string; steps?: Step[] };

export function firstSteps({ entry, steps = [] }: Definition, limit: number): Step[] {
  const found: Step[] = [];
  let next = entry;
  while (next && found.length < limit) {
    const step = steps.find((item) => item.id === next);
    if (!step || found.includes(step)) break;
    found.push(step);
    next = (step.type === 'condition' ? (step.then ?? step.else) : step.next) ?? undefined;
  }
  return found;
}

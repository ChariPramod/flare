const parse = (day: string) => new Date(`${day}T00:00:00Z`);
const print = (date: Date) => date.toISOString().slice(0, 10);

export function localToday(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDays(day: string, count: number) {
  const date = parse(day);
  date.setUTCDate(date.getUTCDate() + count);
  return print(date);
}

export function addMonths(day: string, count: number) {
  const date = parse(day);
  const wanted = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + count);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(wanted, last));
  return print(date);
}

export const weekday = (day: string) => (parse(day).getUTCDay() + 6) % 7;
export const monthOf = (day: string) => day.slice(0, 7);

export function monthWeeks(month: string) {
  const first = `${month}-01`;
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 6 }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => addDays(start, week * 7 + day)),
  );
}

export function dayForKey(day: string, key: string) {
  switch (key) {
    case 'ArrowLeft':
      return addDays(day, -1);
    case 'ArrowRight':
      return addDays(day, 1);
    case 'ArrowUp':
      return addDays(day, -7);
    case 'ArrowDown':
      return addDays(day, 7);
    case 'Home':
      return addDays(day, -weekday(day));
    case 'End':
      return addDays(day, 6 - weekday(day));
    case 'PageUp':
      return addMonths(day, -1);
    case 'PageDown':
      return addMonths(day, 1);
    default:
      return null;
  }
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
  return (day: string) => formatter.format(parse(day));
};
export const formatDay = format({
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
export const formatFullDay = format({
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});
const formatMonthName = format({ month: 'long', year: 'numeric' });
export const formatMonth = (month: string) => formatMonthName(`${month}-01`);

const shortDay = format({ month: 'short', day: 'numeric' });
const shortDayYear = format({ month: 'short', day: 'numeric', year: 'numeric' });
export const monthNames = Array.from({ length: 12 }, (_, index) => {
  const day = `2026-${String(index + 1).padStart(2, '0')}-01`;
  return { short: format({ month: 'short' })(day), full: format({ month: 'long' })(day) };
});

export type DayRange = { start: string; end: string };

export function clampDay(day: string, min?: string, max?: string) {
  if (min && day < min) return min;
  return max && day > max ? max : day;
}

export function orderRange(first: string, second: string): DayRange {
  return first <= second ? { start: first, end: second } : { start: second, end: first };
}

export function formatRange({ start, end }: DayRange) {
  if (start === end) return shortDayYear(start);
  if (start.slice(0, 4) !== end.slice(0, 4)) return `${shortDayYear(start)} – ${shortDayYear(end)}`;
  if (monthOf(start) !== monthOf(end)) return `${shortDay(start)} – ${shortDayYear(end)}`;
  return `${shortDay(start)} – ${Number(end.slice(8))}, ${end.slice(0, 4)}`;
}

export function rangePresets(today: string, min?: string, max?: string) {
  const first = `${monthOf(today)}-01`;
  return [
    { label: 'Last 7 days', start: addDays(today, -6), end: today },
    { label: 'Last 30 days', start: addDays(today, -29), end: today },
    { label: 'This month', start: first, end: addDays(addMonths(first, 1), -1) },
  ].map(({ label, start, end }) => ({
    label,
    range: { start: clampDay(start, min, max), end: clampDay(end, min, max) },
  }));
}

export function bandEdges(day: string, range: DayRange | null) {
  if (!range || range.start === range.end || day < range.start || day > range.end) return null;
  const from =
    day === range.start ? 'middle' : weekday(day) === 0 || day.endsWith('-01') ? 'round' : 'flat';
  const lastOfMonth = monthOf(addDays(day, 1)) !== monthOf(day);
  const to = day === range.end ? 'middle' : weekday(day) === 6 || lastOfMonth ? 'round' : 'flat';
  return { from, to };
}

export function timesOfDay(step: number) {
  return Array.from({ length: Math.ceil(1440 / step) }, (_, index) => {
    const minutes = index * step;
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  });
}

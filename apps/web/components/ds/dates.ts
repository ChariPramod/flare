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

const weekday = (day: string) => (parse(day).getUTCDay() + 6) % 7;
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

export function timesOfDay(step: number) {
  return Array.from({ length: Math.ceil(1440 / step) }, (_, index) => {
    const minutes = index * step;
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  });
}

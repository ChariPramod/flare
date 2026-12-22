export type HourCycle = 12 | 24;
export type TimePart = 'hour' | 'minute';
export type TimeDraft = { hour: number | null; minute: number | null; pm: boolean };

const pad = (value: number) => String(value).padStart(2, '0');

export function localHourCycle(locale?: string): HourCycle {
  const { hourCycle } = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions();
  return hourCycle === 'h11' || hourCycle === 'h12' ? 12 : 24;
}

export function toDraft(time: string | null, pm = false): TimeDraft {
  if (!time) return { hour: null, minute: null, pm };
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return { hour, minute, pm: hour >= 12 };
}

export function fromDraft({ hour, minute }: TimeDraft) {
  return hour === null || minute === null ? null : `${pad(hour)}:${pad(minute)}`;
}

export function showPart(draft: TimeDraft, part: TimePart, cycle: HourCycle) {
  const value = draft[part];
  if (value === null) return '';
  return pad(part === 'hour' && cycle === 12 ? value % 12 || 12 : value);
}

export function setPm(draft: TimeDraft, pm: boolean): TimeDraft {
  return { ...draft, pm, hour: draft.hour === null ? null : (draft.hour % 12) + (pm ? 12 : 0) };
}

export function typeDigit(
  draft: TimeDraft,
  part: TimePart,
  typed: string,
  digit: string,
  cycle: HourCycle,
): { draft: TimeDraft; typed: string; done: boolean } {
  const twelve = part === 'hour' && cycle === 12;
  const highest = twelve ? 12 : part === 'hour' ? 23 : 59;
  const joined = Number(typed + digit);
  const fits = typed !== '' && joined <= highest && !(twelve && joined === 0);
  const text = fits ? typed + digit : digit;
  const value = Number(text);
  const done = text.length === 2 || value * 10 > highest;
  if (twelve && value === 0) return { draft, typed: done ? '' : text, done: false };
  const stored = twelve ? (value % 12) + (draft.pm ? 12 : 0) : value;
  const next = { ...draft, [part]: stored };
  if (next.hour !== null) next.pm = next.hour >= 12;
  return { draft: next, typed: done ? '' : text, done };
}

export function stepPart(draft: TimeDraft, part: TimePart, by: 1 | -1): TimeDraft {
  const count = part === 'hour' ? 24 : 60;
  const from = draft[part] ?? (by === 1 ? -1 : count);
  const next = { ...draft, [part]: (from + by + count) % count };
  if (next.hour !== null) next.pm = next.hour >= 12;
  return next;
}

export function parseTime(text: string) {
  const found = text.trim().match(/^(\d{1,2})(?:[:.h](\d{2}))?\s*([ap])?\.?m?\.?$/i);
  if (!found) return null;
  const minute = Number(found[2] ?? 0);
  const half = found[3]?.toLowerCase();
  let hour = Number(found[1]);
  if (!found[2] && !half) return null;
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? null : `${pad(hour)}:${pad(minute)}`;
}

export function formatTime(time: string, cycle: HourCycle) {
  const draft = toDraft(time);
  if (cycle === 24) return time;
  return `${draft.hour! % 12 || 12}:${pad(draft.minute!)} ${draft.pm ? 'PM' : 'AM'}`;
}

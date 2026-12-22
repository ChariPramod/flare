import { clock, dayStart } from './numbers';

export type AuditRow = {
  id: string;
  action: string;
  resource_id: string | null;
  created_at: string;
};
export type Happened = {
  id: string;
  kind: string;
  text: string;
  times: number;
  time: string;
  dateTime: string;
  failed: boolean;
};

const names: Record<string, string> = {
  api_key: 'API key',
  broadcast: 'Campaign',
  mfa: 'Two-factor',
};

export function sentence(action: string) {
  const [kind = '', ...rest] = action.split('.');
  const words = [names[kind] ?? kind, ...rest].join(' ').replaceAll(/[_-]/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function dayName(at: Date, now: Date) {
  if (at >= dayStart(now)) return 'Today';
  if (at >= dayStart(now, 1)) return 'Yesterday';
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function byDay<T extends { created_at: string }>(rows: T[], now: Date) {
  const days: { label: string; items: T[] }[] = [];
  for (const row of rows) {
    const label = dayName(new Date(row.created_at), now);
    if (days.at(-1)?.label === label) days.at(-1)!.items.push(row);
    else days.push({ label, items: [row] });
  }
  return days;
}

export function happened(rows: AuditRow[], now: Date, limit: number) {
  let left = limit;
  return byDay(rows, now)
    .map(({ label, items }) => {
      const events: Happened[] = [];
      for (const { id, action, created_at } of items) {
        const text = sentence(action);
        const last = events.at(-1);
        if (last?.text === text) last.times += 1;
        else if (left-- > 0)
          events.push({
            id,
            text,
            times: 1,
            kind: action.split('.')[0]!,
            time: clock(new Date(created_at)),
            dateTime: created_at,
            failed: /fail|reject|suspend/.test(action),
          });
        else break;
      }
      return { label, items: events };
    })
    .filter(({ items }) => items.length > 0);
}

const day = 86400000;
export function unusedKeys(
  keys: { created_at: string; last_used_at: string | null; revoked_at: string | null }[],
  now: number,
) {
  return keys.filter(
    (key) => !key.revoked_at && now - Date.parse(key.last_used_at ?? key.created_at) > 90 * day,
  ).length;
}

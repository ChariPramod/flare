import { describe, expect, it } from 'vitest';
import {
  ago,
  busiest,
  daily,
  edited,
  dayStart,
  firstSteps,
  gettingWorse,
  hourStart,
  lastHours,
  level,
  newestFirst,
  outcomes,
  plural,
  sentToday,
  share,
  upTo,
  weekGrid,
  when,
  whole,
  type Volume,
} from './numbers';

const now = new Date(2026, 11, 21, 14, 35);
const at = (hoursBack: number) => new Date(now.getTime() - hoursBack * 3600000);
const row = (period: Date, sent: number, rest: Partial<Volume> = {}): Volume => ({
  period: hourStart(period).toISOString(),
  sent,
  bounced: 0,
  delivered: 0,
  failed: 0,
  suppressed: 0,
  unique_opened: 0,
  unsubscribed: 0,
  ...rest,
});

describe('counts', () => {
  it('writes counts in full until they no longer fit', () => {
    expect(whole(8240)).toBe((8240).toLocaleString());
    expect(whole(124000)).toMatch(/124/);
    expect(whole(124000).length).toBeLessThan(6);
    expect(plural(1, 'contact')).toBe('1 contact');
    expect(plural(2, 'blocked address', 'blocked addresses')).toBe('2 blocked addresses');
    expect(upTo(25, true)).toBe('25+');
  });
  it('never invents a rate and never hides a small one', () => {
    expect(share(0, 0)).toBe('—');
    expect(share(0, 10)).toBe('0%');
    expect(share(1, 5000)).toBe('<0.1%');
    expect(share(452, 1000)).toBe(`${(45.2).toLocaleString()}%`);
  });
});

describe('times', () => {
  it('shortens how long ago something happened', () => {
    const cases: [number, string][] = [
      [0.01, 'now'],
      [0.2, '12m'],
      [3, '3h'],
      [80, '3d'],
      [24 * 30, '4w'],
      [24 * 800, '2y'],
    ];
    for (const [hours, text] of cases)
      expect(ago(at(hours).toISOString(), now.getTime())).toBe(text);
  });
  it('names the day of a scheduled campaign when it is near', () => {
    expect(when(new Date(2026, 11, 21, 18, 5).toISOString(), now)).toBe('Today 18:05');
    const friday = new Date(2026, 11, 25, 9, 0);
    expect(when(friday.toISOString(), now)).toBe(
      `${friday.toLocaleDateString(undefined, { weekday: 'short' })} 09:00`,
    );
    const later = new Date(2027, 0, 9, 9, 0);
    expect(when(later.toISOString(), now)).toBe(
      `${later.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} 09:00`,
    );
  });
});

describe('emails per hour', () => {
  const rows = [row(at(30), 9), row(at(23), 4), row(at(14), 6), row(at(2), 12), row(at(0), 5)];
  it('puts each hour in its own bar, oldest first', () => {
    const hours = lastHours(rows, now).map((item) => item.value);
    expect(hours).toHaveLength(24);
    expect([hours[0], hours[9], hours[21], hours[23]]).toEqual([4, 6, 12, 5]);
    expect(hours.reduce((sum, value) => sum + value, 0)).toBe(27);
    expect(busiest(hours)).toBe(21);
    expect(busiest([0, 0])).toBe(-1);
  });
  it('counts today from midnight, not from 24 hours ago', () => {
    expect(sentToday(rows, now)).toBe(23);
  });
  it('places the week by day and hour', () => {
    const grid = weekGrid([row(at(0), 5), row(new Date(2026, 11, 15, 8), 3), row(at(200), 7)], now);
    expect(grid.map((day) => day.length)).toEqual(Array(7).fill(24));
    expect(grid[6]![14]!.value).toBe(5);
    expect(grid[0]![8]!.value).toBe(3);
    expect(grid.flat().reduce((sum, cell) => sum + cell.value, 0)).toBe(8);
    expect(grid[0]![0]!.at).toEqual(dayStart(now, 6));
  });
  it('gives any activity at least the first shade', () => {
    expect([0, 1, 50, 100].map((value) => level(value, 100))).toEqual([0, 1, 2, 4]);
    expect(level(0, 0)).toBe(0);
  });
});

describe('rates', () => {
  it('skips days without mail and spots a bad trend', () => {
    const days = daily(
      [
        { opened: 5, sent: 10 },
        { opened: 0, sent: 0 },
        { opened: 2, sent: 10 },
      ],
      (day) => day.opened,
      (day) => day.sent,
    );
    expect(days).toEqual([0.5, 0.2]);
    expect(gettingWorse(days, true)).toBe(true);
    expect(gettingWorse(days, false)).toBe(false);
    expect(gettingWorse([0.5], true)).toBe(false);
  });
  it('splits sent emails so that the bar adds up', () => {
    const result = outcomes(
      row(now, 100, { bounced: 4, unique_opened: 40, failed: 2, suppressed: 1 }),
    );
    expect(result).toEqual({ delivered: 96, opened: 40, unopened: 56, bounced: 4, failed: 3 });
  });
});

describe('automation steps', () => {
  it('follows the path and stops at a missing or repeated step', () => {
    const steps = [
      { id: 'a', type: 'wait', next: 'b' },
      { id: 'b', type: 'condition', then: null, else: 'c' },
      { id: 'c', type: 'send_email', next: 'a' },
    ];
    expect(firstSteps({ entry: 'a', steps }, 2).map((step) => step.id)).toEqual(['a', 'b']);
    expect(firstSteps({ entry: 'a', steps }, 9).map((step) => step.id)).toEqual(['a', 'b', 'c']);
    expect(firstSteps({ entry: 'gone', steps }, 3)).toEqual([]);
    expect(firstSteps({}, 3)).toEqual([]);
  });
});

it('puts the latest edit first and copes with a row that has no date', () => {
  const rows = [
    { id: 'none' },
    { id: 'old', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'new', updated_at: '2026-02-01T00:00:00Z' },
  ];
  expect(newestFirst(rows).map((row) => row.id)).toEqual(['new', 'old', 'none']);
  expect(edited(rows[0]!)).toBeUndefined();
  expect(edited(rows[2]!, Date.parse('2026-02-01T03:00:00Z'))).toBe('edited 3h');
});

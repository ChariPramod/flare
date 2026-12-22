import { describe, expect, it } from 'vitest';
import {
  speedScale,
  busyHours,
  destinationHealth,
  destinations,
  errorsOf,
  fineOf,
  foldRest,
  markOf,
  ordered,
  periodTitle,
  rateChange,
  reportRange,
  strips,
  stripText,
  tryingOf,
  type Destination,
  type ProviderRow,
  type ProviderVolume,
  type VolumeRow,
} from './data';

const place = (name: string, sent: number, more: Partial<Destination> = {}): Destination => ({
  name,
  others: 0,
  sent,
  delivered: sent,
  bounced: 0,
  median: 1000,
  slowest: 4000,
  ...more,
});

describe('periods', () => {
  const now = new Date(2026, 11, 22, 14, 32);
  it('starts a day on the hour and longer periods at midnight', () => {
    expect(reportRange('1', now)).toMatchObject({
      start_date: new Date(2026, 11, 21, 15).toISOString(),
      granularity: 'hourly',
    });
    expect(reportRange('7', now)).toMatchObject({
      start_date: '2026-12-16',
      granularity: 'daily',
    });
  });
  it('names an hour by its day', () => {
    expect(periodTitle(new Date(2026, 11, 22, 11).toISOString(), now)).toBe(
      'Today, 11:00 to 12:00',
    );
    expect(periodTitle(new Date(2026, 11, 21, 23).toISOString(), now)).toBe(
      'Yesterday, 23:00 to 00:00',
    );
    expect(periodTitle('2026-12-20', now)).toBe('Sunday, Dec 20');
  });
  it('compares the delivery rate with the day before', () => {
    const row = (hoursAgo: number, sent: number, delivered: number) =>
      ({
        period: new Date(2026, 11, 22, 14 - hoursAgo).toISOString(),
        sent,
        delivered,
      }) as VolumeRow;
    expect(rateChange([row(30, 100, 98), row(2, 100, 99)], now)).toBeCloseTo(1);
    expect(rateChange([row(2, 100, 99)], now)).toBeUndefined();
  });
});

describe('counts', () => {
  it('never counts one recipient twice', () => {
    const totals = { sent: 100, delivered: 90, bounced: 4, failed: 3 };
    expect(fineOf(totals)).toBe(96);
    expect(errorsOf(totals)).toBe(7);
    expect(tryingOf(totals)).toBe(6);
    expect(tryingOf({ sent: 2, delivered: 2, bounced: 1 })).toBe(0);
  });
  it('puts every hour of the week in its row', () => {
    const grid = busyHours([
      { period: new Date(2026, 11, 21, 9).toISOString(), sent: 4 },
      { period: new Date(2026, 11, 20, 23).toISOString(), sent: 2 },
    ]);
    expect(grid[0]![9]).toBe(4);
    expect(grid[6]![23]).toBe(2);
  });
});

describe('destinations', () => {
  it('joins volume and speed and leaves out places nothing went to', () => {
    const rows = [
      { provider: 'gmail.com', sent: 5, delivered: 4, bounced: 1 },
      { provider: 'quiet.example', sent: 0, delivered: 0, bounced: 0 },
    ] as ProviderRow[];
    expect(
      destinations(rows, [{ provider: 'gmail.com', recipients: 5, p50_ms: 10, p95_ms: 20 }]),
    ).toEqual([place('gmail.com', 5, { delivered: 4, bounced: 1, median: 10, slowest: 20 })]);
  });
  it('sorts and folds the rest into one row', () => {
    const rows = ordered(
      [place('a', 1), place('b', 3), place('c', 2), place('d', 1)],
      'sent',
      false,
    );
    expect(rows.map(({ name }) => name)).toEqual(['b', 'c', 'a', 'd']);
    expect(foldRest(rows, 3)).toBe(rows);
    expect(foldRest(rows, 2).at(-1)).toMatchObject({ name: '2 more', others: 2, sent: 2 });
  });
  it('says what is wrong, bounces first', () => {
    expect(destinationHealth(place('a', 100), 300000).text).toBe('Healthy');
    expect(destinationHealth(place('a', 100, { slowest: 300000 }), 300000).text).toBe('Slow');
    expect(destinationHealth(place('a', 100, { slowest: 300000, bounced: 2 }), 300000).text).toBe(
      'Bouncing',
    );
  });
  it('marks each hour and describes the strip', () => {
    const row = (sent: number, bounced: number, failed = 0, delivery_delayed = 0) => ({
      ...{ sent, bounced, failed, delivery_delayed },
    });
    expect(markOf(row(0, 0))).toBe('none');
    expect(markOf(row(0, 0, 2))).toBe('bad');
    expect(markOf(row(100, 1))).toBe('watch');
    expect(markOf(row(100, 0))).toBe('good');
    const marks = strips(
      [{ provider: 'a', period: '2026-12-21', ...row(10, 0) }] as ProviderVolume['data'],
      ['2026-12-20', '2026-12-21'],
    );
    expect(marks.get('a')).toEqual(['none', 'good']);
    expect(stripText(marks.get('a')!, 'days')).toBe('2 days: 1 good, 1 without email');
  });
});

describe('the delivery time scale', () => {
  it('keeps fast and slow providers apart on one line', () => {
    const { ticks, share } = speedScale([
      { p50_ms: 1400, p95_ms: 4800 },
      { p50_ms: 9200, p95_ms: 348600 },
    ]);
    expect(ticks).toEqual([1000, 10000, 60000, 600000]);
    expect(share(1000)).toBe(0);
    expect(share(600000)).toBe(1);
    expect(share(4800) - share(1400)).toBeGreaterThan(0.15);
  });
  it('always has a length', () => {
    expect(speedScale([{ p50_ms: 0, p95_ms: 0 }]).ticks).toEqual([1, 10]);
    expect(speedScale([{ p50_ms: 1000, p95_ms: 1000 }]).ticks).toEqual([1000, 10000]);
  });
});

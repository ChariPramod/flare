import { describe, expect, it } from 'vitest';
import { dayOf, everyDay, metricRange, rangeTimes, readRange } from './address';

const now = new Date(2026, 11, 22, 10, 30);
const read = (text: string) => new URLSearchParams(text);

describe('the dates in the address', () => {
  it('reads plain days and older addresses with a time', () => {
    expect(readRange(read('from=2026-12-01&to=2026-12-05'))).toEqual({
      start: '2026-12-01',
      end: '2026-12-05',
    });
    expect(dayOf(new Date(2026, 11, 3, 15).toISOString())).toBe('2026-12-03');
  });
  it('ignores days that are missing, broken or reversed', () => {
    for (const text of ['', 'from=2026-12-01', 'from=x&to=y', 'from=2026-12-05&to=2026-12-01'])
      expect(readRange(read(text))).toBeNull();
  });
  it('covers whole local days and never asks for the future', () => {
    const past = rangeTimes({ start: '2026-12-01', end: '2026-12-02' }, now);
    expect(new Date(past.from)).toEqual(new Date(2026, 11, 1));
    expect(new Date(past.to)).toEqual(new Date(2026, 11, 2, 23, 59, 59, 999));
    expect(rangeTimes({ start: '2026-12-22', end: '2026-12-22' }, now).to).toBe(now.toISOString());
  });
});

describe('the metrics range', () => {
  it('shows a week unless the address asks for something else', () => {
    expect(metricRange(read(''), now)).toEqual({ start: '2026-12-16', end: '2026-12-22' });
    expect(metricRange(read('days=30'), now).start).toBe('2026-11-23');
    expect(metricRange(read('days=-4'), now).start).toBe('2026-12-16');
  });
  it('stays within what the API answers', () => {
    expect(metricRange(read('from=2020-01-01&to=2026-12-22'), now).start).toBe('2026-12-16');
    expect(metricRange(read('from=2026-12-20&to=2027-01-20'), now).end).toBe('2026-12-22');
  });
});

it('gives every day in the range a count', () => {
  const rows = [{ day: '2026-12-02T00:00:00.000Z', sent: 4, delivered: 3 }];
  expect(
    everyDay(rows, { from: '2026-12-01T00:00:00.000Z', to: '2026-12-03T09:00:00.000Z' }),
  ).toEqual([
    { day: '2026-12-01', sent: 0, delivered: 0 },
    { day: '2026-12-02', sent: 4, delivered: 3 },
    { day: '2026-12-03', sent: 0, delivered: 0 },
  ]);
});

import { expect, it } from 'vitest';
import { bestOf, canCompare, compareHref, comparedRates, readCompared } from './campaign-compare';
import type { CampaignLine } from './campaign-root';

const line = (id: string, open_rate: number | null, bounce_rate = 0, sent = 100) =>
  ({ id, results: { open_rate, bounce_rate, sent } }) as CampaignLine;
const rate = (name: string) => comparedRates.find((item) => item.rate === name)!;

it('keeps at most six different campaigns in the address', () => {
  expect(readCompared('a,b,a,,c')).toEqual(['a', 'b', 'c']);
  expect(readCompared(null)).toEqual([]);
  expect(readCompared('1,2,3,4,5,6,7')).toHaveLength(6);
  expect(compareHref(['a', 'b'])).toBe('/broadcasts?compare=a,b');
});
it('marks the best value, high for opens and low for bounces', () => {
  const rows = [line('a', 0.4, 0.02), line('b', 0.5, 0.01)];
  expect(bestOf(rows, rate('open_rate'))).toBe('b');
  expect(bestOf(rows, rate('bounce_rate'))).toBe('b');
});
it('marks nothing on a tie, with one campaign or before anything was sent', () => {
  expect(bestOf([line('a', 0.4), line('b', 0.4)], rate('open_rate'))).toBeUndefined();
  expect(bestOf([line('a', 0.4)], rate('open_rate'))).toBeUndefined();
  expect(bestOf([line('a', 0.4), line('b', 0, 0, 0)], rate('open_rate'))).toBeUndefined();
});
it('compares only campaigns that went out', () => {
  expect(['draft', 'scheduled', 'sent', 'waiting'].map((status) => canCompare({ status }))).toEqual(
    [false, false, true, true],
  );
});

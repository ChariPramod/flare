import { describe, expect, it } from 'vitest';
import { mergeRows, type LiveRow } from './live-rows';

type Item = { id: string };
const item = (id: string): Item => ({ id });
const still = (ids: string): LiveRow<Item>[] =>
  [...ids].map((id) => ({ item: item(id), phase: 'still' }));
const text = (rows: LiveRow<Item>[]) => rows.map((row) => `${row.item.id}:${row.phase}`).join(' ');

describe('live rows', () => {
  it('marks a new row and leaves the others still', () => {
    expect(text(mergeRows(still('ab'), ['n', 'a', 'b'].map(item)))).toBe(
      'n:arrived a:still b:still',
    );
  });
  it('keeps a row that leaves in its place', () => {
    expect(text(mergeRows(still('abc'), ['a', 'c'].map(item)))).toBe('a:still b:leaving c:still');
    expect(text(mergeRows(still('abc'), ['b', 'c'].map(item)))).toBe('a:leaving b:still c:still');
    expect(text(mergeRows(still('abc'), []))).toBe('a:leaving b:leaving c:leaving');
  });
  it('puts a new first row above the one that leaves', () => {
    expect(text(mergeRows(still('ab'), ['n', 'b'].map(item)))).toBe('n:arrived a:leaving b:still');
  });
  it('opens a row again when it comes back half way', () => {
    const rows = mergeRows(still('ab'), [item('b')]);
    expect(text(mergeRows(rows, ['a', 'b'].map(item)))).toBe('a:arrived b:still');
  });
});

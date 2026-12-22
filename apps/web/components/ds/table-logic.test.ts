import { describe, expect, it } from 'vitest';
import {
  nextSort,
  noSelection,
  pageForKey,
  pageItems,
  pageRange,
  pageState,
  selectedCount,
  sortRows,
  togglePage,
  toggleRow,
} from './table-logic';

const page = ['a', 'b', 'c'];
const ticked = (...ids: string[]) => ({ ids: new Set(ids) });

describe('sorting', () => {
  it('starts in the column’s own direction and turns on the second click', () => {
    const first = nextSort(null, 'sent', 'descending');
    expect(first).toEqual({ column: 'sent', direction: 'descending' });
    expect(nextSort(first, 'sent', 'descending').direction).toBe('ascending');
    expect(nextSort(first, 'name', 'ascending')).toEqual({
      column: 'name',
      direction: 'ascending',
    });
  });
  it('orders numbers by value and words the way people do', () => {
    expect(sortRows([10, 9, 100], 'ascending', (row) => row)).toEqual([9, 10, 100]);
    expect(sortRows(['Item 10', 'item 9'], 'ascending', (row) => row)).toEqual([
      'item 9',
      'Item 10',
    ]);
  });
  it('keeps empty values last both ways and leaves the source alone', () => {
    const rows = [null, 2, 5];
    expect(sortRows(rows, 'ascending', (row) => row)).toEqual([2, 5, null]);
    expect(sortRows(rows, 'descending', (row) => row)).toEqual([5, 2, null]);
    expect(rows).toEqual([null, 2, 5]);
  });
});

describe('selection', () => {
  it('knows none, some and all of a page', () => {
    expect(pageState(noSelection, page)).toBe(false);
    expect(pageState(ticked('b'), page)).toBe('indeterminate');
    expect(pageState(ticked('a', 'b', 'c', 'z'), page)).toBe(true);
    expect(pageState(noSelection, [])).toBe(false);
  });
  it('ticks the rest of a page from some, and clears only that page', () => {
    expect([...togglePage(ticked('b', 'z'), page).ids].sort()).toEqual(['a', 'b', 'c', 'z']);
    expect([...togglePage(ticked('a', 'b', 'c', 'z'), page).ids]).toEqual(['z']);
  });
  it('falls back to this page when a row leaves “all”', () => {
    const all = { ids: new Set(page), all: true };
    expect(selectedCount(all, 240)).toBe(240);
    const next = toggleRow(all, 'b', page);
    expect(next.all).toBeUndefined();
    expect([...next.ids]).toEqual(['a', 'c']);
  });
});

describe('pages', () => {
  it('counts what is on the page', () => {
    expect(pageRange(1, 25, 240)).toEqual([1, 25]);
    expect(pageRange(10, 25, 240)).toEqual([226, 240]);
    expect(pageRange(1, 25, 0)).toEqual([0, 0]);
  });
  it('always fills seven places once there are more than seven pages', () => {
    for (let current = 1; current <= 12; current++) {
      const items = pageItems(current, 12);
      expect(items).toHaveLength(7);
      expect(items).toContain(current);
      expect(items[0]).toBe(1);
      expect(items.at(-1)).toBe(12);
      expect(new Set(items).size).toBe(7);
    }
    expect(pageItems(2, 3)).toEqual([1, 2, 3]);
  });
  it('stops at both ends', () => {
    expect(pageForKey('ArrowLeft', 1, 10)).toBe(1);
    expect(pageForKey('ArrowRight', 9, 10)).toBe(10);
    expect(pageForKey('End', 2, 10)).toBe(10);
    expect(pageForKey('Enter', 2, 10)).toBeUndefined();
  });
});

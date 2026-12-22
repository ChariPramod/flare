import { describe, expect, it } from 'vitest';
import { nextColor, labelColors } from './labels';
import {
  closed,
  filterCount,
  noFilters,
  readView,
  searchesWide,
  threadsQuery,
  viewParams,
} from './view';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const read = (query: string) => readView(new URLSearchParams(query));

describe('the address of an inbox', () => {
  it('starts in the inbox with nothing open', () => {
    expect(read('')).toMatchObject({ folder: 'inbox', q: '', ...closed, ...noFilters });
  });

  it('ignores what it does not know', () => {
    expect(
      read('folder=secret&thread=../1&write=delete&labels=x,,y&start=yesterday&unread=1'),
    ).toEqual(read(''));
  });

  it('survives a round trip', () => {
    const view = read(
      `folder=spam&q=order&from=ana&assignee=none&labels=${id},${other}&unread=yes&files=yes&start=2026-12-01&thread=${id}&write=reply&email=${other}`,
    );
    const params = new URLSearchParams(
      Object.entries(viewParams(view)).filter(([, value]) => value),
    );
    expect(readView(params)).toEqual(view);
    expect(filterCount(view)).toBe(7);
  });

  it('clears a value with an empty one', () => {
    expect(viewParams({ folder: 'inbox', unread: false, labels: [], thread: '' })).toEqual({
      folder: '',
      unread: '',
      labels: '',
      thread: '',
    });
  });

  it('lists a folder without a search', () => {
    expect(threadsQuery(read(`folder=archive&unread=yes&assignee=none&labels=${id}`), 50)).toBe(
      `threads?limit=50&folders=archive&labels=${id}&assignee=none&read=false`,
    );
  });

  it('searches the open folders together, spam and trash alone', () => {
    expect(searchesWide(read('q=order'))).toBe(true);
    expect(threadsQuery(read('q=order'), 50, id)).toBe(
      `threads/search?limit=50&folders=inbox%2Carchive%2Csent&query=order&after=${id}`,
    );
    expect(threadsQuery(read('folder=trash&q=order'), 50)).toContain('folders=trash');
    expect(threadsQuery(read('files=yes'), 50)).toContain('threads/search?');
  });

  it('covers the whole last day', () => {
    const query = new URLSearchParams(
      threadsQuery(read('start=2026-12-01&end=2026-12-01'), 50).split('?')[1],
    );
    const span = Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!);
    expect(span).toBe(24 * 60 * 60 * 1000 - 1);
  });
});

describe('label colours', () => {
  it('offers a colour that is still free', () => {
    expect(nextColor([])).toBe(labelColors[0]![1]);
    expect(nextColor([{ color: labelColors[0]![1].toLowerCase() }])).toBe(labelColors[1]![1]);
    expect(nextColor(labelColors.map(([, color]) => ({ color })))).toMatch(/^#/);
  });
});

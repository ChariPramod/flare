import { describe, expect, it } from 'vitest';
import { readAddress, usualSort, writeAddress } from './campaign-list-address';

const fields = [
  { id: 'audience', label: 'Audience', options: [] },
  { id: 'opened', label: 'Opened', operators: [{ value: 'over', label: 'over' }] },
];
const columns = ['name', 'date', 'opened'];
const read = (query: string) => readAddress(new URLSearchParams(query), fields, columns);
const start = 'https://flare.test/broadcasts';

describe('campaign list address', () => {
  it('reads the usual view from an empty address', () => {
    expect(read('')).toEqual({
      status: 'all',
      search: '',
      filters: [],
      sort: usualSort,
      page: 1,
      pageSize: 25,
    });
  });

  it('gives back what it wrote', () => {
    const wanted = {
      status: 'sent',
      search: 'spring sale',
      filters: [
        { id: 'audience-1', field: 'audience', operator: 'is', values: ['one', 'two'] },
        { id: 'audience-2', field: 'audience', operator: 'is-not', values: ['three'] },
        { id: 'opened-1', field: 'opened', operator: 'over', values: ['40'] },
      ],
      sort: { column: 'opened', direction: 'ascending' as const },
      page: 3,
      pageSize: 50,
    };
    expect(read(writeAddress(start, wanted).search)).toEqual(wanted);
  });

  it('goes back to the first page when the view narrows', () => {
    const url = writeAddress(`${start}?page=4&status=sent`, { search: 'gala' });
    expect(url.search).toBe('?status=sent&q=gala');
  });

  it('leaves the usual view out of the address', () => {
    const url = writeAddress(`${start}?page=4&per=50&sort=name&status=sent&q=a`, {
      status: 'all',
      search: ' ',
      sort: usualSort,
      pageSize: 25,
      page: 1,
    });
    expect(url.href).toBe(start);
  });

  it('ignores parts it does not know', () => {
    const address = read('sort=-owner&page=-2&per=7&filter=owner:is:me&filter=opened:near:4');
    expect(address).toMatchObject({ filters: [], sort: usualSort, page: 1, pageSize: 25 });
  });
});

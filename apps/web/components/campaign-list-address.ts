import { newFilter, type Filter, type FilterField } from './ds/filter-logic';
import type { TableSort } from './ds/table-logic';

export const pageSizes = [10, 25, 50, 100];
const usualSize = 25;
export const usualSort: TableSort = { column: 'date', direction: 'descending' };

export type ListAddress = {
  status: string;
  search: string;
  filters: Filter[];
  sort: TableSort;
  page: number;
  pageSize: number;
};

function readFilter(text: string, fields: FilterField[], taken: Filter[]): Filter[] {
  const [name = '', operator = '', values = ''] = text.split(':');
  const field = fields.find(({ id }) => id === name);
  const known = field?.operators ?? [{ value: 'is' }, { value: 'is-not' }];
  if (!field || !known.some(({ value }) => value === operator)) return [];
  return [
    {
      ...newFilter(field, taken),
      operator,
      values: values.split(',').filter(Boolean),
    },
  ];
}

export function readAddress(
  params: Pick<URLSearchParams, 'get' | 'getAll'>,
  fields: FilterField[],
  columns: string[],
): ListAddress {
  const sort = params.get('sort') ?? '';
  const column = sort.replace(/^-/, '');
  const page = Number(params.get('page'));
  const pageSize = Number(params.get('per'));
  return {
    status: params.get('status') ?? 'all',
    search: params.get('q') ?? '',
    filters: params
      .getAll('filter')
      .reduce<Filter[]>((taken, text) => [...taken, ...readFilter(text, fields, taken)], []),
    sort: columns.includes(column)
      ? { column, direction: sort.startsWith('-') ? 'descending' : 'ascending' }
      : usualSort,
    page: Number.isInteger(page) && page > 0 ? page : 1,
    pageSize: pageSizes.includes(pageSize) ? pageSize : usualSize,
  };
}

export function writeAddress(href: string, change: Partial<ListAddress>) {
  const url = new URL(href);
  const put = (name: string, value: string, usual: string) =>
    value === usual ? url.searchParams.delete(name) : url.searchParams.set(name, value);
  const { status, search, filters, sort, page, pageSize } = change;
  if (status !== undefined) put('status', status, 'all');
  if (search !== undefined) put('q', search.trim(), '');
  if (filters) {
    url.searchParams.delete('filter');
    for (const { field, operator, values } of filters)
      url.searchParams.append('filter', `${field}:${operator}:${values.join(',')}`);
  }
  if (sort) {
    const text = `${sort.direction === 'descending' ? '-' : ''}${sort.column}`;
    put('sort', text, `-${usualSort.column}`);
  }
  if (pageSize) put('per', String(pageSize), String(usualSize));
  put('page', String(page ?? 1), '1');
  return url;
}

import type { Filter } from '../ds/filter-logic';

export const readFilters = (params: URLSearchParams, names: string[]): Filter[] =>
  names.flatMap((field) => {
    const value = params.get(field);
    return value ? [{ id: `${field}-1`, field, operator: 'is', values: [value] }] : [];
  });

export const latest = (filters: Filter[], names: string[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      filters.findLast(({ field, values }) => field === name && values.length)?.values.at(-1) ?? '',
    ]),
  );

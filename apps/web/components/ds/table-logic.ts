export type SortDirection = 'ascending' | 'descending';
export type TableSort = { column: string; direction: SortDirection };
export type TableSelection = { ids: ReadonlySet<string>; all?: boolean };

export const noSelection: TableSelection = { ids: new Set() };

export function nextSort(
  sort: TableSort | null | undefined,
  column: string,
  first: SortDirection,
): TableSort {
  if (sort?.column !== column) return { column, direction: first };
  return { column, direction: sort.direction === 'ascending' ? 'descending' : 'ascending' };
}

export type SortValue = string | number | null | undefined;
const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function sortRows<Row>(
  rows: readonly Row[],
  direction: SortDirection,
  read: (row: Row) => SortValue,
) {
  const turn = direction === 'ascending' ? 1 : -1;
  const missing = (value: SortValue) => value === null || value === undefined || value === '';
  return rows.toSorted((one, other) => {
    const a = read(one);
    const b = read(other);
    if (missing(a) || missing(b)) return Number(missing(a)) - Number(missing(b));
    const order =
      typeof a === 'number' && typeof b === 'number' ? a - b : words.compare(String(a), String(b));
    return order * turn;
  });
}

export function isSelected(selection: TableSelection, id: string) {
  return Boolean(selection.all) || selection.ids.has(id);
}

export function selectedCount(selection: TableSelection, total: number) {
  return selection.all ? total : selection.ids.size;
}

export function pageState(selection: TableSelection, page: readonly string[]) {
  const ticked = page.filter((id) => isSelected(selection, id)).length;
  if (!ticked) return false;
  return ticked === page.length ? true : 'indeterminate';
}

export function toggleRow(
  selection: TableSelection,
  id: string,
  page: readonly string[],
): TableSelection {
  const ids = new Set(selection.all ? page : selection.ids);
  if (!ids.delete(id)) ids.add(id);
  return { ids };
}

export function togglePage(selection: TableSelection, page: readonly string[]): TableSelection {
  const ids = new Set(selection.all ? page : selection.ids);
  const full = pageState(selection, page) === true;
  for (const id of page) {
    if (full) ids.delete(id);
    else ids.add(id);
  }
  return { ids };
}

export function pageCountOf(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function pageRange(page: number, pageSize: number, total: number) {
  if (!total) return [0, 0] as const;
  return [(page - 1) * pageSize + 1, Math.min(page * pageSize, total)] as const;
}

export function pageItems(page: number, count: number): (number | 'gap-start' | 'gap-end')[] {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 'gap-end', count];
  if (page >= count - 3) {
    return [1, 'gap-start', count - 4, count - 3, count - 2, count - 1, count];
  }
  return [1, 'gap-start', page - 1, page, page + 1, 'gap-end', count];
}

export function pageForKey(key: string, page: number, count: number) {
  const target = { ArrowLeft: page - 1, ArrowRight: page + 1, Home: 1, End: count }[key];
  return target === undefined ? undefined : Math.min(Math.max(target, 1), count);
}

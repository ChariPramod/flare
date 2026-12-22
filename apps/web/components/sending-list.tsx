'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Banner } from './ds/banner';
import { Button, IconButton } from './ds/button';
import {
  DataTable,
  type DataTableProps,
  type TableColumn,
  type TableSelection,
  type TableSort,
} from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { formatNumber } from './ds/motion';
import { Pagination } from './ds/pagination';
import { pageCountOf, sortRows, type SortValue } from './ds/table-logic';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { message, ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

export type ListColumn<Row> = TableColumn<Row> & { read?: (row: Row) => SortValue };
type Query = {
  isPending: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => unknown;
};
const pageSizes = [10, 25, 50, 100];
const usualSize = 25;
const typingPause = 300;

const nameOf = (prefix: string, key: string) => (prefix ? `${prefix}_${key}` : key);

type Selecting<Row> = Pick<
  DataTableProps<Row>,
  'selection' | 'onSelectionChange' | 'bulkActions' | 'total'
>;
const nothing: TableSelection = { ids: new Set() };

export function useSelection(place: string) {
  const [state, setState] = useState({ place, selection: nothing });
  if (place !== state.place) setState({ place, selection: nothing });
  return [
    place === state.place ? state.selection : nothing,
    (selection: TableSelection) => setState({ place, selection }),
    () => setState({ place, selection: nothing }),
  ] as const;
}

export function writeAddress(
  prefix: string,
  values: Record<string, string>,
  how: 'push' | 'replace' = 'replace',
) {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(nameOf(prefix, key), value);
    else url.searchParams.delete(nameOf(prefix, key));
  }
  if (url.href === location.href) return;
  if (how === 'push') history.pushState(null, '', url);
  else history.replaceState(null, '', url);
}

export function readPage(value: string) {
  const page = Number(value || 1);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

export function useArrivals<Item>(
  items: Item[] | undefined,
  name: (item: Item) => string,
  place = '',
) {
  const [state, setState] = useState({ place, items, arrived: new Set<string>() });
  if (place !== state.place) setState({ place, items, arrived: new Set() });
  else if (items && items !== state.items) {
    const before = state.items && new Set(state.items.map(name));
    setState({
      place,
      items,
      arrived: new Set(before ? items.map(name).filter((id) => !before.has(id)) : []),
    });
  }
  return state.arrived;
}

export function useTyped(value: string, onChange: (value: string) => void) {
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  if (value !== seen) {
    setSeen(value);
    if (value !== typed.trim()) setTyped(value);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    typed,
    (next: string) => {
      setTyped(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => onChange(next.trim()), typingPause);
    },
  ] as const;
}

export function ListTable<Row>({
  tour,
  label,
  noun,
  query,
  rows,
  columns,
  rowId,
  rowName,
  rowHref,
  onRowOpen,
  searchLabel,
  searchText,
  prefix = '',
  shortcut = '/',
  filters,
  keep,
  filtered = false,
  onClearFilters,
  firstSort = null,
  empty,
  paged = true,
  footer,
  lines = 1,
  arrived,
  actions,
  bulkActions,
}: {
  tour?: string;
  label: string;
  noun: string;
  query: Query;
  rows: Row[] | undefined;
  columns: ListColumn<Row>[];
  rowId: (row: Row) => string;
  rowName?: (row: Row) => string;
  rowHref?: (row: Row) => string;
  onRowOpen?: (row: Row) => void;
  searchLabel: string;
  searchText: (row: Row) => string;
  prefix?: string;
  shortcut?: string | null;
  filters?: ReactNode;
  keep?: (row: Row) => boolean;
  filtered?: boolean;
  onClearFilters?: () => void;
  firstSort?: TableSort | null;
  empty: ReactNode;
  paged?: boolean;
  footer?: ReactNode;
  lines?: 1 | 2;
  arrived?: ReadonlySet<string>;
  actions?: ReactNode;
  bulkActions?: (chosen: Row[], clear: () => void) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const params = useSearchParams();
  const read = (key: string) => params.get(nameOf(prefix, key)) ?? '';
  const asking = read('q');
  const [typed, type] = useTyped(asking, (q) => writeAddress(prefix, { q, page: '' }));
  const [written, setWritten] = useState(asking);
  const search = paged ? written : typed;
  const [sort, setSort] = useState<TableSort | null>(firstSort);
  useEffect(() => {
    if (!paged) return;
    setWritten(new URLSearchParams(location.search).get(nameOf(prefix, 'q')) ?? '');
  }, [paged, params, prefix]);

  const all = rows ?? [];
  const words = paged ? search.trim().toLocaleLowerCase() : '';
  const matches = all.filter(
    (row) =>
      (!keep || keep(row)) && (!words || searchText(row).toLocaleLowerCase().includes(words)),
  );
  const sortValue = columns.find(({ id }) => id === sort?.column)?.read;
  const sorted = sort && sortValue ? sortRows(matches, sort.direction, sortValue) : matches;
  const asked = Number(read('page_size'));
  const pageSize = pageSizes.includes(asked) ? asked : usualSize;
  const askedPage = readPage(read('page'));
  const page = Math.min(askedPage, pageCountOf(sorted.length, pageSize));
  const shown = paged ? sorted.slice((page - 1) * pageSize, page * pageSize) : sorted;

  const settings = new URLSearchParams(params);
  settings.delete(nameOf(prefix, 'page'));
  const [selection, select, unselect] = useSelection(`${words}?${settings}`);
  const chosen = selection.all ? sorted : all.filter((row) => selection.ids.has(rowId(row)));

  const settled = search === read('q');
  const beyond = paged && settled && rows !== undefined && !query.error && askedPage !== page;
  useEffect(() => {
    if (beyond) writeAddress(prefix, { page: page > 1 ? String(page) : '' });
  }, [beyond, page, prefix]);

  const changeSearch = (value: string) => {
    if (!paged) return type(value);
    setWritten(value);
    writeAddress(prefix, { q: value, page: '' });
  };
  const clear = () => {
    changeSearch('');
    writeAddress(prefix, { q: '', page: '' });
    onClearFilters?.();
    root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
  };
  const retry = (
    <Button
      variant="outline"
      size="sm"
      loading={query.isFetching}
      onClick={() => void query.refetch()}
    >
      Retry
    </Button>
  );
  const failed = Boolean(query.error);
  const hasRows = all.length > 0;
  const looking = Boolean(words) || Boolean(asking) || filtered;
  const unmatched = hasRows || (!paged && askedPage === 1 && looking);

  return (
    <div ref={root} role="group" aria-label={label} data-tour={tour} className={styles.list}>
      {failed && hasRows && (
        <Banner tone="red" title="Refresh failed, showing previously loaded results" action={retry}>
          {message(query.error)}
        </Banner>
      )}
      <span role="status" className="visually-hidden">
        {words &&
          rows &&
          `${formatNumber(matches.length)} ${matches.length === 1 ? 'match' : 'matches'} from ${formatNumber(all.length)} loaded results`}
      </span>
      <DataTable
        label={label}
        columns={columns}
        rows={shown}
        rowId={rowId}
        rowName={rowName}
        rowHref={rowHref}
        onRowOpen={onRowOpen}
        total={sorted.length}
        noun={noun}
        lines={lines}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        arrived={arrived}
        selection={bulkActions && selection}
        onSelectionChange={select}
        bulkActions={bulkActions?.(chosen, unselect)}
        sort={sort}
        onSortChange={(next) => {
          setSort(next);
          if (paged) writeAddress(prefix, { page: '' });
        }}
        toolbar={
          (hasRows || query.isPending || looking) && (
            <TableToolbar
              search={
                <TableSearch
                  label={searchLabel}
                  value={search}
                  shortcut={shortcut}
                  onValueChange={changeSearch}
                />
              }
              action={
                <>
                  {actions}
                  <IconButton
                    label={`Refresh ${label}`}
                    size="sm"
                    variant="outline"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                  >
                    <RotateCw size={16} aria-hidden="true" />
                  </IconButton>
                </>
              }
            >
              {filters}
            </TableToolbar>
          )
        }
        empty={
          failed ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title={`${label} could not be loaded`}
              action={retry}
            >
              {message(query.error)}
            </EmptyState>
          ) : unmatched ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title="No matching results"
              action={
                <Button variant="outline" size="sm" onClick={clear}>
                  Clear search and show all
                </Button>
              }
            >
              {hasRows
                ? `None of the ${formatNumber(all.length)} loaded ${noun} match.`
                : `No ${noun} match the search and filters.`}
            </EmptyState>
          ) : (
            empty
          )
        }
        footer={
          paged
            ? sorted.length > 0 && (
                <Pagination
                  aria-label={`${label} pages`}
                  page={page}
                  total={sorted.length}
                  pageSize={pageSize}
                  pageSizes={pageSizes}
                  onPageChange={(next) =>
                    writeAddress(prefix, { page: next > 1 ? String(next) : '' }, 'push')
                  }
                  onPageSizeChange={(size) =>
                    writeAddress(
                      prefix,
                      { page: '', page_size: size === usualSize ? '' : String(size) },
                      'push',
                    )
                  }
                />
              )
            : footer
        }
      />
    </div>
  );
}

export function ServerPages({
  label,
  previous,
  next,
  previousText = 'Previous',
  nextText = 'Next',
  onPrevious,
  onNext,
  children,
}: {
  label: string;
  previous: string;
  next: string;
  previousText?: string;
  nextText?: string;
  onPrevious?: () => void;
  onNext?: () => void;
  children: ReactNode;
}) {
  return (
    <nav aria-label={label} className={styles.pages}>
      <p aria-live="polite">{children}</p>
      <Button
        size="sm"
        variant="outline"
        aria-label={previous}
        disabled={!onPrevious}
        onClick={onPrevious}
      >
        {previousText}
      </Button>
      <Button size="sm" variant="outline" aria-label={next} disabled={!onNext} onClick={onNext}>
        {nextText}
      </Button>
    </nav>
  );
}

export type CursorPage<Row> = { has_more: boolean; data: Row[] };
export const cursorSize = 25;

export function CursorList<Row extends { id: string }>({
  tour,
  label,
  noun,
  query,
  place,
  after,
  onTurn,
  filtered,
  toolbar,
  nothingFound,
  empty,
  ...table
}: {
  tour?: string;
  label: string;
  noun: string;
  query: UseQueryResult<CursorPage<Row>>;
  place: string;
  after: string;
  onTurn: (after: string) => void;
  filtered: boolean;
  toolbar: ReactNode;
  nothingFound: ReactNode;
  empty: ReactNode;
  columns: TableColumn<Row>[];
  rowName: (row: Row) => string;
  rowHref?: (row: Row) => string;
  onRowOpen?: (row: Row) => void;
} & Selecting<Row>) {
  const rows = query.data?.data ?? [];
  const last = rows.at(-1);
  const arrived = useArrivals(query.isPlaceholderData ? undefined : query.data?.data, rowId, place);
  const more = query.data?.has_more && last && !query.isPlaceholderData;
  return (
    <div role="group" aria-label={label} data-tour={tour} className={styles.list}>
      {Boolean(query.error) && rows.length > 0 && (
        <ProblemBanner
          title="Refresh failed, showing previously loaded results"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <DataTable
        {...table}
        label={label}
        rows={rows}
        rowId={rowId}
        lines={2}
        arrived={arrived}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        toolbar={(query.isPending || rows.length > 0 || filtered) && toolbar}
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title={`${label} could not be loaded`}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  Retry
                </Button>
              }
            >
              {message(query.error)}
            </EmptyState>
          ) : filtered ? (
            nothingFound
          ) : (
            empty
          )
        }
        footer={
          (after || query.data?.has_more) && (
            <ServerPages
              label={`Pages of ${noun}`}
              previous="Newest"
              next="Older"
              previousText="Newest"
              nextText="Older"
              onPrevious={after ? () => onTurn('') : undefined}
              onNext={more ? () => onTurn(last.id) : undefined}
            >
              {`${after ? 'Older' : 'Newest'} ${noun} · ${cursorSize} a page`}
            </ServerPages>
          )
        }
      />
    </div>
  );
}

const rowId = ({ id }: { id: string }) => id;

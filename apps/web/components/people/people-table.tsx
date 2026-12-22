'use client';

import { useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { useApi } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { Button } from '../ds/button';
import { DataTable, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Pagination } from '../ds/pagination';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { readPage, useArrivals, useSelection, useTyped, writeAddress } from '../sending-list';
import { message, ProblemBanner } from '../sending-parts';
import styles from './people.module.css';
import { personHref, personName, type Person } from './person';

export type PeoplePage<Row> = { data: Row[]; has_more: boolean; total: number };
export type Chosen<Row> = { rows: Row[]; all: boolean; count: number };
export const nobody = <span className={styles.none}>–</span>;

export const personColumn: TableColumn<Person> = {
  id: 'person',
  header: 'Person',
  cell: (row) => (
    <TableTitle
      leading={<Avatar name={personName(row)} decorative />}
      title={<span title={personName(row)}>{personName(row)}</span>}
      detail={<span className={styles.mono}>{row.subscriber_id}</span>}
    />
  ),
};
export const emailColumn: TableColumn<Person> = {
  id: 'email',
  header: 'Email',
  width: 240,
  cell: ({ email }) => (email ? <span title={email}>{email}</span> : nobody),
};

const pageSize = 25;
const firstPage = { page: '', after: '', before: '' };
const rowId = ({ id }: { id: string }) => id;

type TableProps<Row> = {
  tour?: string;
  label: string;
  path: string;
  filters?: Record<string, string>;
  controls?: ReactNode;
  columns: TableColumn<Row>[];
  onClearFilters?: () => void;
  empty: ReactNode;
  bulkActions?: (chosen: Chosen<Row>, clear: () => void) => ReactNode;
};

export function PeopleTable<Row extends Person>({
  nothingFound,
  ...table
}: TableProps<Row> & { nothingFound: string }) {
  return (
    <CursorTable
      noun="people"
      rowName={personName}
      rowHref={(row) => personHref(row.subscriber_id)}
      searchLabel="Name, ID, email or phone"
      noMatch={{ title: 'Nobody matches', text: nothingFound, clear: 'Show everyone' }}
      {...table}
    />
  );
}

export function CursorTable<Row extends { id: string }>({
  tour,
  label,
  noun,
  path,
  include,
  filters = {},
  controls,
  columns,
  rowName,
  rowHref,
  searchLabel,
  onClearFilters,
  noMatch,
  empty,
  bulkActions,
}: TableProps<Row> & {
  noun: string;
  include?: string;
  rowName: (row: Row) => string;
  rowHref: (row: Row) => string;
  searchLabel: string;
  noMatch: { title: string; text: string; clear: string };
}) {
  const params = useSearchParams();
  const search = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const before = after ? '' : (params.get('before') ?? '');
  const page = after || before ? Math.max(readPage(params.get('page') ?? ''), 2) : 1;
  const matching = new URLSearchParams({ ...filters, ...(search && { search }) });
  const query = useApi<PeoplePage<Row>>(
    `${path}?${new URLSearchParams([
      ...matching,
      ['limit', String(pageSize)],
      ...(include ? [['include', include]] : []),
      ...(after ? [['after', after]] : []),
      ...(before ? [['before', before]] : []),
    ])}`,
    undefined,
    true,
  );
  const [text, type] = useTyped(search, (q) =>
    writeAddress('', { q: q.slice(0, 100), ...firstPage }),
  );
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const place = `${path}?${matching}/${after}/${before}`;
  const arrived = useArrivals(query.isPlaceholderData ? undefined : query.data?.data, rowId, place);
  const [selection, select, unselect] = useSelection(place);
  const chosen = {
    rows: rows.filter((row) => selection.all || selection.ids.has(row.id)),
    all: Boolean(selection.all),
    count: selection.all ? total : selection.ids.size,
  };
  const narrowed = matching.size > 0;
  const looking = narrowed || page > 1;
  const turn = (next: number) => {
    if (next === 1) return writeAddress('', firstPage, 'push');
    const edge = next > page ? rows.at(-1) : rows[0];
    if (!edge || query.isPlaceholderData) return;
    writeAddress(
      '',
      next > page
        ? { page: String(next), after: edge.id, before: '' }
        : { page: String(next), after: '', before: edge.id },
      'push',
    );
  };
  const retry = () => void query.refetch();
  return (
    <div role="group" aria-label={label} data-tour={tour} className={styles.list}>
      {rows.length > 0 && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={retry}
        />
      )}
      <DataTable
        label={label}
        noun={noun}
        lines={2}
        columns={columns}
        rows={rows}
        rowId={rowId}
        rowName={rowName}
        rowHref={rowHref}
        total={total}
        arrived={arrived}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        selection={bulkActions && selection}
        onSelectionChange={select}
        bulkActions={bulkActions?.(chosen, unselect)}
        toolbar={
          (query.isPending || rows.length > 0 || looking) && (
            <TableToolbar
              search={
                <TableSearch
                  label={searchLabel}
                  value={text}
                  onValueChange={type}
                  loading={query.isPlaceholderData}
                />
              }
            >
              {controls}
            </TableToolbar>
          )
        }
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title={`${label} could not be loaded`}
              action={
                <Button size="sm" variant="outline" loading={query.isFetching} onClick={retry}>
                  Retry
                </Button>
              }
            >
              {message(query.error)}
            </EmptyState>
          ) : looking ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title={narrowed ? noMatch.title : 'Nothing on this page'}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    type('');
                    writeAddress('', { q: '', ...firstPage });
                    onClearFilters?.();
                  }}
                >
                  {noMatch.clear}
                </Button>
              }
            >
              {narrowed ? noMatch.text : 'The list ends before this page.'}
            </EmptyState>
          ) : (
            empty
          )
        }
        footer={
          rows.length > 0 && (
            <Pagination
              aria-label={`${label} pages`}
              page={page}
              total={total}
              pageSize={pageSize}
              selected={chosen.count}
              jump={false}
              onPageChange={turn}
            />
          )
        }
      />
    </div>
  );
}

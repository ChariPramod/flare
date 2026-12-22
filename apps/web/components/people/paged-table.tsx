'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Button } from '../ds/button';
import { DataTable, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { ServerPages, useArrivals, writeAddress } from '../sending-list';
import { message, ProblemBanner } from '../sending-parts';
import styles from './people.module.css';

export const pageSize = 25;
const rowId = ({ id }: { id: string }) => id;

export function PagedTable<Row extends { id: string }>({
  tour,
  label,
  noun,
  query,
  page,
  place,
  filtered,
  toolbar,
  onClear,
  nothingFound,
  empty,
  ...table
}: {
  tour?: string;
  label: string;
  noun: string;
  query: UseQueryResult<{ data: Row[] }>;
  page: number;
  place: string;
  filtered: boolean;
  toolbar: ReactNode;
  onClear: () => void;
  nothingFound: { title: string; text: string; clear: string };
  empty: ReactNode;
  columns: TableColumn<Row>[];
  rowName: (row: Row) => string;
  rowHref: (row: Row) => string;
}) {
  const rows = query.data?.data ?? [];
  const more = rows.length === pageSize && !query.isPlaceholderData;
  const arrived = useArrivals(query.isPlaceholderData ? undefined : query.data?.data, rowId, place);
  const turn = (next: number) => writeAddress('', { page: next > 1 ? String(next) : '' }, 'push');
  const looking = filtered || page > 1;
  return (
    <div role="group" aria-label={label} data-tour={tour} className={styles.list}>
      {rows.length > 0 && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <DataTable
        {...table}
        label={label}
        noun={noun}
        lines={2}
        rows={rows}
        rowId={rowId}
        arrived={arrived}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        toolbar={(query.isPending || rows.length > 0 || looking) && toolbar}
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
          ) : looking ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title={filtered ? nothingFound.title : 'Nothing on this page'}
              action={
                <Button size="sm" variant="outline" onClick={onClear}>
                  {nothingFound.clear}
                </Button>
              }
            >
              {filtered ? nothingFound.text : 'The list ends before this page.'}
            </EmptyState>
          ) : (
            empty
          )
        }
        footer={
          rows.length > 0 &&
          (page > 1 || more) && (
            <ServerPages
              label={`Pages of ${noun}`}
              previous="Previous page"
              next="Next page"
              onPrevious={page > 1 ? () => turn(page - 1) : undefined}
              onNext={more ? () => turn(page + 1) : undefined}
            >
              {`${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + rows.length}`}
            </ServerPages>
          )
        }
      />
    </div>
  );
}

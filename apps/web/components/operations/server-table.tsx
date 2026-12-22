'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { useRef, type ReactNode } from 'react';
import { Button } from '../ds/button';
import { DataTable, type DataTableProps } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { TableToolbar } from '../ds/table-toolbar';
import { ReadError, ReadFailure } from '../monitoring/parts';
import card from '../monitoring/table-card.module.css';
import { ServerPages, writeAddress } from '../sending-list';
import styles from './operations.module.css';

export function ServerTable<Row>({
  tour,
  title,
  heading = true,
  action,
  query,
  rows,
  page,
  pageSize,
  search,
  filters,
  filtered,
  onClear,
  elsewhere,
  note,
  empty,
  ...table
}: Omit<
  DataTableProps<Row>,
  'label' | 'rows' | 'toolbar' | 'footer' | 'loading' | 'refreshing' | 'total'
> & {
  tour?: string;
  title: string;
  heading?: boolean;
  action?: ReactNode;
  query: UseQueryResult<unknown>;
  rows?: Row[];
  page: number;
  pageSize: number;
  search?: ReactNode;
  filters?: ReactNode;
  filtered: boolean;
  onClear: () => void;
  elsewhere?: ReactNode;
  note?: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const shown = rows ?? [];
  const full = shown.length === pageSize;
  const turn = (next: number) => writeAddress('', { page: next > 1 ? String(next) : '' }, 'push');
  const name = title.toLowerCase();
  const failed = Boolean(query.error) && rows === undefined;
  const clear = () => {
    onClear();
    root.current?.querySelector<HTMLElement>('input, button')?.focus();
  };
  return (
    <section ref={root} aria-label={title} data-tour={tour} className={card.section}>
      <DataTable
        {...table}
        label={title}
        rows={shown}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        toolbar={
          <div className={card.top}>
            {heading && (
              <div className={card.heading}>
                <h2>{title}</h2>
                {action && <div>{action}</div>}
              </div>
            )}
            {(search || filters) && <TableToolbar search={search}>{filters}</TableToolbar>}
            {note}
            {!failed && <ReadError query={query} />}
          </div>
        }
        empty={
          failed ? (
            <ReadFailure query={query} />
          ) : page > 1 ? (
            <EmptyState
              size="compact"
              title="Nothing on this page"
              action={
                <Button size="sm" onClick={() => turn(1)}>
                  Go to the first page
                </Button>
              }
            >
              The list ends before page {page}.
            </EmptyState>
          ) : filtered ? (
            <EmptyState
              size="compact"
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title="No matching results"
              action={
                <span className={styles.toolbar}>
                  <Button size="sm" onClick={clear}>
                    Clear filters
                  </Button>
                  {elsewhere}
                </span>
              }
            >
              Nothing matches the search and filters you chose.
            </EmptyState>
          ) : (
            empty
          )
        }
        footer={
          (page > 1 || full) && (
            <ServerPages
              label={`${title} pages`}
              previous={`Previous page of ${name}`}
              next={`Next page of ${name}`}
              onPrevious={page > 1 ? () => turn(page - 1) : undefined}
              onNext={full ? () => turn(page + 1) : undefined}
            >
              Page {page}
            </ServerPages>
          )
        }
      />
    </section>
  );
}

'use client';
import type { ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { DataTable, type DataTableProps } from '../ds/data-table';
import { EmptyState } from '../ds/empty-state';
import { ReadError, ReadFailure } from './parts';
import styles from './table-card.module.css';

export function TableCard<Row>({
  id,
  tour,
  title,
  note,
  action,
  query,
  empty,
  ...table
}: Omit<DataTableProps<Row>, 'label' | 'toolbar' | 'loading' | 'refreshing' | 'empty'> & {
  id?: string;
  tour?: string;
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  query: Pick<
    UseQueryResult<unknown>,
    'data' | 'error' | 'isPending' | 'isFetching' | 'isPlaceholderData' | 'refetch'
  >;
  empty: { title: string; text: ReactNode; action?: ReactNode };
}) {
  const failed = Boolean(query.error) && query.data === undefined;
  return (
    <section id={id} aria-label={title} data-tour={tour} className={styles.section}>
      <DataTable
        {...table}
        label={title}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        toolbar={
          <div className={styles.top}>
            <div className={styles.heading}>
              <h2>{title}</h2>
              {note && <p>{note}</p>}
              {action && <div>{action}</div>}
            </div>
            {!failed && <ReadError query={query} />}
          </div>
        }
        empty={
          failed ? (
            <ReadFailure query={query} />
          ) : (
            <EmptyState size="compact" title={empty.title} action={empty.action}>
              {empty.text}
            </EmptyState>
          )
        }
      />
    </section>
  );
}

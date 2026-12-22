'use client';
import { useCallback, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isMissing } from '../lib/api';
import { Button } from './ds/button';
import { useDelayed } from './ds/delayed';
import { EmptyState } from './ds/empty-state';
import { PageBody } from './ds/page-layout';
import { Skeleton } from './ds/skeleton';
import { pageCountOf, sortRows, type SortValue, type TableSort } from './ds/table-logic';
import { words } from './save-dock';
import { ServerPages } from './sending-list';
import styles from './content-parts.module.css';

export function useReload(section: string) {
  const client = useQueryClient();
  return useCallback(
    (refetchType: 'active' | 'none' = 'active') =>
      client.invalidateQueries({
        refetchType,
        predicate: ({ queryKey: [kind, path] }) =>
          kind === 'api' &&
          String(path)
            .replace(/^platform\//, '')
            .startsWith(section),
      }),
    [client, section],
  );
}

export function CursorPages({
  noun,
  after,
  last,
  hasMore,
  onTurn,
}: {
  noun: string;
  after: string;
  last?: string;
  hasMore: boolean;
  onTurn: (after: string) => void;
}) {
  if (!after && !hasMore) return null;
  return (
    <ServerPages
      label={`Pages of ${noun}`}
      previous={`First page of ${noun}`}
      next={`Next page of ${noun}`}
      previousText="First page"
      nextText="Next page"
      onPrevious={after ? () => onTurn('') : undefined}
      onNext={hasMore && last ? () => onTurn(last) : undefined}
    >
      {after ? `More ${noun}` : `First ${noun}`}
    </ServerPages>
  );
}

export function useRows<Row>(
  rows: Row[],
  {
    text: say,
    sorts,
    first,
    pageSize,
  }: {
    text: (row: Row) => string;
    sorts: Record<string, (row: Row) => SortValue>;
    first: TableSort;
    pageSize: number;
  },
) {
  const [text, setText] = useState('');
  const [sort, setSort] = useState(first);
  const [wanted, setPage] = useState(1);
  const search = text.trim().toLowerCase();
  const found = rows.filter((row) => say(row).toLowerCase().includes(search));
  const page = Math.min(wanted, pageCountOf(found.length, pageSize));
  return {
    text,
    setText: (next: string) => {
      setText(next);
      setPage(1);
    },
    sort,
    setSort,
    page,
    setPage,
    pageSize,
    total: found.length,
    shown: sortRows(found, sort.direction, sorts[sort.column]!).slice(
      (page - 1) * pageSize,
      page * pageSize,
    ),
  };
}

export function NothingFound({ text, onClear }: { text: string; onClear: () => void }) {
  return (
    <EmptyState
      kind="no-results"
      title={`Nothing matches “${text.trim()}”`}
      action={
        <Button variant="outline" onClick={onClear}>
          Clear the search
        </Button>
      }
    >
      Check the spelling, or search for a part of the name.
    </EmptyState>
  );
}

export function Failure({
  error,
  what,
  headingLevel,
  onRetry,
}: {
  error: unknown;
  what: string;
  headingLevel?: 1;
  onRetry: () => void;
}) {
  return (
    <EmptyState
      kind="failure"
      headingLevel={headingLevel}
      title={`${what} could not be loaded`}
      action={
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      {words(error)}
    </EmptyState>
  );
}

export function MissingPage({
  error,
  what,
  list,
  onRetry,
}: {
  error: unknown;
  what: string;
  list: { label: string; href: string };
  onRetry: () => void;
}) {
  return (
    <PageBody>
      <div className={styles.card}>
        {isMissing(error) ? (
          <EmptyState
            headingLevel={1}
            title={`This ${what} does not exist`}
            action={
              <Button variant="outline" href={list.href}>
                {list.label}
              </Button>
            }
          >
            It may belong to another environment, or the link is wrong.
          </EmptyState>
        ) : (
          <Failure headingLevel={1} error={error} what={`This ${what}`} onRetry={onRetry} />
        )}
      </div>
    </PageBody>
  );
}

export function Waiting({ children }: { children: ReactNode }) {
  const shown = useDelayed(true);
  return (
    <div className={styles.waiting} role="status" aria-label="Loading">
      {shown && children}
    </div>
  );
}

export function EditorSkeleton({ height = 640 }: { height?: number }) {
  return (
    <div className={styles.skeleton}>
      <Skeleton width={96} height={18} />
      <Skeleton width="100%" height={36} />
      <Skeleton width="100%" height={height} />
    </div>
  );
}

export function WaitingPage() {
  return (
    <PageBody>
      <Waiting>
        <div className={styles.skeleton}>
          <Skeleton width={260} height={28} />
          <Skeleton width={180} height={18} />
          <EditorSkeleton />
        </div>
      </Waiting>
    </PageBody>
  );
}

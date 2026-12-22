'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useApi, type WorkflowRow } from '../../lib/api';
import { Button } from '../ds/button';
import { EmptyState } from '../ds/empty-state';
import { SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import type { CursorPage } from '../sending-list';
import { ProblemBanner, words } from '../sending-parts';
import { runStatuses, type RunSummary } from '../workflows/run-text';
import styles from './people.module.css';
import { RunList } from './run-list';

const any = 'any';
const step = 10;

export function PersonRuns({ id }: { id: string }) {
  const [status, setStatus] = useState(any);
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const names = new Map(
    workflows.data?.data.map((row) => [row.identifier, row.definition.name] as const),
  );
  const path = `platform/subscribers/${encodeURIComponent(id)}/runs`;
  const query = useInfiniteQuery({
    queryKey: ['api', path, status],
    queryFn: ({ pageParam, signal }) =>
      api<CursorPage<RunSummary>>(
        `${path}?${new URLSearchParams({
          limit: String(step),
          ...(status !== any && { status }),
          ...(pageParam && { after: pageParam }),
        })}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    initialPageParam: '',
    getNextPageParam: ({ has_more, data }) => (has_more ? data.at(-1)?.id : undefined),
    refetchInterval: ({ state }) => (state.data && state.data.pages.length > 1 ? false : 10000),
    retry: false,
  });
  const runs = query.data?.pages.flatMap(({ data }) => data) ?? [];
  return (
    <SectionCard
      role="region"
      aria-label="Runs"
      title="Runs"
      data-tour="subscribers-runs"
      description="Every workflow that ran for this person, newest first. Open one to see why a message was sent or not."
      action={
        (runs.length > 0 || status !== any) && (
          <Select
            size="sm"
            aria-label="Status of the runs"
            className={styles.pick}
            value={status}
            onValueChange={setStatus}
          >
            <SelectItem value={any}>Any status</SelectItem>
            {runStatuses.map((value) => (
              <SelectItem key={value} value={value}>
                {words(value)}
              </SelectItem>
            ))}
          </Select>
        )
      }
    >
      <div className={styles.fields}>
        <ProblemBanner
          title="The runs did not load"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading runs"
          skeleton={
            <>
              <SkeletonRow columns={3} />
              <SkeletonRow columns={3} />
              <SkeletonRow columns={3} />
            </>
          }
        >
          {runs.length ? (
            <RunList
              label="Runs"
              runs={runs}
              name={(run) => names.get(run.workflow_id) ?? run.workflow_id}
            />
          ) : (
            !query.error && (
              <EmptyState
                size="compact"
                title={status === any ? 'No workflow ran for this person yet' : 'No run like this'}
              >
                {status === any
                  ? 'Trigger one with their subscriber ID and it shows up here.'
                  : 'Choose another status to see the rest.'}
              </EmptyState>
            )
          )}
        </SkeletonSwap>
        {query.hasNextPage && (
          <div className={styles.buttons}>
            <Button
              size="sm"
              variant="outline"
              loading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              Show older runs
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

'use client';

import { Play } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { date, isMissing, useApi } from '../../lib/api';
import { shortMoment } from '../campaign-model';
import { Button } from '../ds/button';
import { DataTable, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import {
  cursorSize,
  ServerPages,
  useArrivals,
  useTyped,
  writeAddress,
  type CursorPage,
} from '../sending-list';
import { EngineMissing, message, ProblemBanner } from '../sending-parts';
import { RunDrawer, RunStatusPill } from './run-steps';
import { errorOf, lasted, personTitle, runPerson, runStatuses, type RunSummary } from './run-text';
import styles from './runs-panel.module.css';

const names: Record<string, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function whatNext(run: RunSummary) {
  const error = run.status === 'running' ? null : errorOf(run.error);
  if (error) return error.message.replaceAll('`', '');
  if (run.status === 'running' && run.next_step_at && Date.parse(run.next_step_at) > Date.now())
    return `Goes on ${shortMoment(run.next_step_at)}`;
  return lasted(run.created_at, run.completed_at) ?? '';
}

const columns: TableColumn<RunSummary>[] = [
  {
    id: 'person',
    header: 'Person',
    cell: (run) => <TableTitle title={<span title={run.subscriber_id}>{personTitle(run)}</span>} />,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 140,
    cell: (run) => <RunStatusPill run={run} />,
  },
  {
    id: 'next',
    header: 'What happens',
    width: 300,
    cell: (run) => {
      const text = whatNext(run);
      return (
        <span className={styles.next} title={text}>
          {text}
        </span>
      );
    },
  },
  {
    id: 'started',
    header: 'Started',
    width: 148,
    cell: (run) => (
      <time dateTime={run.created_at} title={date(run.created_at)} className={styles.time}>
        {shortMoment(run.created_at)}
      </time>
    ),
  },
];

export function RunsPanel({
  workflow,
  writable,
  onTest,
}: {
  workflow: string;
  writable: boolean;
  onTest: () => void;
}) {
  const params = useSearchParams();
  const status = runStatuses.find((value) => value === params.get('status')) ?? '';
  const person = params.get('person') ?? '';
  const trigger = params.get('trigger') ?? '';
  const after = params.get('after') ?? '';
  const change = (values: Record<string, string>) => writeAddress('', { ...values, after: '' });
  const [typed, type] = useTyped(person, (next) => change({ person: next }));
  const request = new URLSearchParams({
    limit: String(cursorSize),
    ...(status && { status }),
    ...(person && { subscriber_id: person }),
    ...(trigger && { transaction_id: trigger }),
    ...(after && { after }),
  }).toString();
  const query = useApi<CursorPage<RunSummary>>(
    `platform/workflows/${encodeURIComponent(workflow)}/runs?${request}`,
    3000,
    true,
  );
  const rows = query.data?.data ?? [];
  const last = rows.at(-1);
  const arrived = useArrivals(
    query.isPlaceholderData ? undefined : query.data?.data,
    (run) => run.id,
    request,
  );
  const filtered = Boolean(status || person || trigger);
  const clear = () => {
    type('');
    change({ status: '', person: '', trigger: '' });
  };
  const retry = () => void query.refetch();
  if (isMissing(query.error) && !query.data) return <EngineMissing />;
  return (
    <div className={styles.panel}>
      {query.error && rows.length > 0 && (
        <ProblemBanner
          title="These runs may be out of date"
          error={query.error}
          busy={query.isFetching}
          onRetry={retry}
        />
      )}
      <DataTable
        label="Runs of this workflow"
        noun="runs"
        columns={columns}
        rows={rows}
        rowId={(run) => run.id}
        rowName={(run) => `the run for ${runPerson(run)}`}
        onRowOpen={(run) => writeAddress('', { run: run.id })}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        arrived={arrived}
        toolbar={
          (query.isPending || rows.length > 0 || filtered) && (
            <TableToolbar
              search={
                <TableSearch
                  label="Find by subscriber ID"
                  value={typed}
                  loading={query.isPlaceholderData}
                  onValueChange={type}
                />
              }
            >
              <FilterChips label="Status of the run">
                <FilterChip selected={!status} onSelectedChange={() => change({ status: '' })}>
                  All
                </FilterChip>
                {runStatuses.map((value) => (
                  <FilterChip
                    key={value}
                    selected={value === status}
                    onSelectedChange={(on) => change({ status: on ? value : '' })}
                  >
                    {names[value]}
                  </FilterChip>
                ))}
              </FilterChips>
              {trigger && (
                <FilterChip selected onSelectedChange={() => change({ trigger: '' })}>
                  One trigger only
                </FilterChip>
              )}
            </TableToolbar>
          )
        }
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              title="The runs did not load"
              action={
                <Button variant="outline" size="sm" loading={query.isFetching} onClick={retry}>
                  Try again
                </Button>
              }
            >
              {message(query.error)}
            </EmptyState>
          ) : filtered ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title="No run matches"
              action={
                <Button variant="outline" size="sm" onClick={clear}>
                  Show all runs
                </Button>
              }
            >
              The search looks for the whole subscriber ID.
            </EmptyState>
          ) : (
            <EmptyState
              picture={<EmptyPicture name="events" />}
              title="This workflow has not run yet"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  leading={<Play size={16} aria-hidden="true" />}
                  onClick={onTest}
                >
                  Test it now
                </Button>
              }
            >
              Every trigger starts one run for each person. You will see here what each step did.
            </EmptyState>
          )
        }
        footer={
          (after || query.data?.has_more) && (
            <ServerPages
              label="Pages of runs"
              previous="Newest runs"
              next="Older runs"
              previousText="Newest"
              nextText="Older"
              onPrevious={after ? () => writeAddress('', { after: '' }, 'push') : undefined}
              onNext={
                query.data?.has_more && last && !query.isPlaceholderData
                  ? () => writeAddress('', { after: last.id }, 'push')
                  : undefined
              }
            >
              {`${after ? 'Older' : 'Newest'} runs · ${cursorSize} a page`}
            </ServerPages>
          )
        }
      />
      <RunDrawer
        workflow={workflow}
        id={params.get('run')}
        writable={writable}
        onClose={() => writeAddress('', { run: '' })}
      />
    </div>
  );
}

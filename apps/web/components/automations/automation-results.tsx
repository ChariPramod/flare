'use client';

import { isMissing, useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Connections } from '../connections';
import { Failure } from '../content-parts';
import { DataTable, TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { StatRow } from '../ds/page-layout';
import { Skeleton, SkeletonSwap } from '../ds/skeleton';
import { StatTile } from '../ds/stat-tile';
import { EngineMissing, ProblemBanner } from '../sending-parts';
import { StepIcon } from '../workflows/step-icon';
import { kindName } from '../workflows/steps';
import panel from '../workflows/runs-panel.module.css';
import { ownType } from './run-text';
import type { Definition } from './sequence';

type Emails = {
  total: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  open_rate: number | null;
  click_rate: number | null;
};
type StepCount = {
  key: string;
  type: string;
  entered: number;
  completed: number;
  waiting: number;
  failed: number;
  skipped: number;
  emails?: Emails;
};
type Stats = {
  runs: {
    total: number;
    running: number;
    completed: number;
    failed: number;
    cancelled: number;
    skipped: number;
    goal_reached: number;
  };
  steps: StepCount[];
};

const percent = (rate: number | null | undefined) =>
  rate === null || rate === undefined ? undefined : Math.round(rate * 1000) / 10;
const share = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}% of all runs` : undefined;

export function AutomationResults({ id, definition }: { id: string; definition: Definition }) {
  const query = useApi<Stats>(`platform/automations/${id}/stats`, 5000);
  const stats = query.data;
  const names = new Map(definition.steps.map((step) => [step.id, step.name]));
  if (!stats && query.error)
    return isMissing(query.error) ? (
      <EngineMissing />
    ) : (
      <Failure error={query.error} what="The results" onRetry={() => void query.refetch()} />
    );
  const nameOf = (step: StepCount) =>
    step.type === 'trigger' ? 'Started' : (names.get(step.key) ?? kindName(ownType(step.type)));
  const rate = (value: number | null | undefined, count?: number) => {
    const shown = percent(value);
    return shown === undefined ? (
      <TableNumber value={null} />
    ) : (
      <span title={`${count} ${count === 1 ? 'person' : 'people'}`}>
        <TableNumber value={shown} decimals={1} unit="%" />
      </span>
    );
  };
  const columns: TableColumn<StepCount>[] = [
    {
      id: 'step',
      header: 'Step',
      cell: (step) => (
        <TableTitle
          leading={step.type === 'trigger' ? undefined : <StepIcon type={step.type} />}
          title={nameOf(step)}
          detail={step.type === 'trigger' ? definition.trigger : kindName(ownType(step.type))}
        />
      ),
    },
    {
      id: 'entered',
      header: 'Reached',
      kind: 'number',
      width: 96,
      cell: (step) => <TableNumber value={step.entered} />,
    },
    {
      id: 'waiting',
      header: 'Waiting',
      kind: 'number',
      width: 96,
      cell: (step) => <TableNumber value={step.waiting} />,
    },
    {
      id: 'completed',
      header: 'Done',
      kind: 'number',
      width: 88,
      cell: (step) => <TableNumber value={step.completed} />,
    },
    {
      id: 'failed',
      header: 'Failed',
      kind: 'number',
      width: 88,
      cell: (step) => <TableNumber value={step.failed} />,
    },
    {
      id: 'delivered',
      header: 'Delivered',
      kind: 'number',
      width: 104,
      cell: ({ emails }) => <TableNumber value={emails ? emails.delivered : null} />,
    },
    {
      id: 'opened',
      header: 'Opened',
      kind: 'number',
      width: 96,
      cell: ({ emails }) => rate(emails?.open_rate, emails?.opened),
    },
    {
      id: 'clicked',
      header: 'Clicked',
      kind: 'number',
      width: 96,
      cell: ({ emails }) => rate(emails?.click_rate, emails?.clicked),
    },
  ];
  const runs = stats?.runs;
  const runsWith = (status: string, count: number) =>
    count
      ? hrefOf('automation-run', { parent_id: id, filter: status ? { status } : {} })
      : undefined;
  return (
    <div className={panel.panel}>
      {stats && query.error && (
        <ProblemBanner
          title="These results may be out of date"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the results"
        skeleton={<Skeleton width="100%" height={112} />}
      >
        {runs && (
          <StatRow label="Runs of this automation">
            <StatTile label="Started" value={runs.total} href={runsWith('', runs.total)} />
            <StatTile
              label="In progress"
              value={runs.running}
              href={runsWith('running', runs.running)}
            />
            <StatTile
              label="Completed"
              value={runs.completed}
              note={share(runs.completed, runs.total)}
              href={runsWith('completed', runs.completed)}
            />
            <StatTile
              label="Failed"
              value={runs.failed}
              note={share(runs.failed, runs.total)}
              href={runsWith('failed', runs.failed)}
            />
          </StatRow>
        )}
      </SkeletonSwap>
      <DataTable
        label="Results of each step"
        noun="steps"
        lines={2}
        loading={query.isPending}
        columns={columns}
        rows={stats?.runs.total ? stats.steps : []}
        rowId={(step) => step.key}
        empty={
          <EmptyState picture={<EmptyPicture name="events" />} title="No results yet">
            You will see here how many contacts reached each step, and what they did with your
            emails.
          </EmptyState>
        }
      />
      <Connections kind="automation" id={id} />
    </div>
  );
}

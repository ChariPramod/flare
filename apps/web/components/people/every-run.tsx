'use client';

import { useApi } from '../../lib/api';
import { pathOf } from '../../lib/request-code';
import { Button } from '../ds/button';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { CursorList, writeAddress, type CursorPage } from '../sending-list';
import { When } from '../sending-parts';
import { RunStatusPill } from '../workflows/run-steps';
import { errorOf, personTitle, type RunSummary } from '../workflows/run-text';
import {
  ActivityToolbar,
  clearActivity,
  useActivityFilter,
  useWorkflowNames,
} from './activity-filters';
import { runHref } from './run-list';

export function EveryRun() {
  const { runs, narrowed, after } = useActivityFilter();
  const { name } = useWorkflowNames();
  const path = pathOf(runs);
  const query = useApi<CursorPage<RunSummary>>(`platform${path}`, 5000, true);
  const columns: TableColumn<RunSummary>[] = [
    {
      id: 'person',
      header: 'Person',
      cell: (row) => (
        <TableTitle
          title={<span title={row.subscriber_id}>{personTitle(row)}</span>}
          detail={errorOf(row.error)?.message.replaceAll('`', '')}
        />
      ),
    },
    {
      id: 'workflow',
      header: 'Workflow',
      width: 200,
      cell: (row) => <span title={name(row.workflow_id)}>{name(row.workflow_id)}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      kind: 'pill',
      width: 132,
      cell: (row) => <RunStatusPill run={row} />,
    },
    {
      id: 'next',
      header: 'Next step',
      width: 132,
      cell: (row) => <When at={row.next_step_at} />,
    },
    {
      id: 'created_at',
      header: 'Started',
      width: 132,
      cell: (row) => <When at={row.created_at} />,
    },
  ];
  return (
    <CursorList
      tour="activity-list"
      label="Runs"
      noun="runs"
      query={query}
      place={path}
      after={after}
      onTurn={(next) => writeAddress('', { after: next }, 'push')}
      columns={columns}
      rowName={personTitle}
      rowHref={runHref}
      filtered={narrowed || Boolean(after)}
      toolbar={<ActivityToolbar view="people" loading={query.isPlaceholderData} />}
      nothingFound={
        <EmptyState
          kind="no-results"
          picture={<EmptyPicture name="search" />}
          title="No run matches"
          action={
            <Button size="sm" variant="outline" onClick={clearActivity}>
              Show every run
            </Button>
          }
        >
          If a person never shows up for a workflow, it was not triggered for them.
        </EmptyState>
      }
      empty={
        <EmptyState
          headingLevel={2}
          picture={<EmptyPicture name="events" />}
          title="No workflow has run yet"
          action={
            <Button size="sm" variant="outline" href="/workflows">
              Open workflows
            </Button>
          }
        >
          Trigger one for somebody, and you see here how it went for them.
        </EmptyState>
      }
    />
  );
}

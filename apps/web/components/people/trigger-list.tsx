'use client';

import { useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { pathOf } from '../../lib/request-code';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { When } from '../sending-parts';
import {
  ActivityToolbar,
  clearActivity,
  useActivityFilter,
  useWorkflowNames,
} from './activity-filters';
import { PagedTable } from './paged-table';
import styles from './people.module.css';
import { triggerState, type Trigger } from './triggers';

export function TriggerList() {
  const { triggers, narrowed, page } = useActivityFilter();
  const { name } = useWorkflowNames();
  const path = pathOf(triggers).replace(/^\/v1\//, '');
  const query = useApi<{ data: Trigger[] }>(path, 5000, true);
  const columns: TableColumn<Trigger>[] = [
    {
      id: 'workflow',
      header: 'Workflow',
      cell: (row) => (
        <TableTitle
          title={<span title={name(row.workflow_id)}>{name(row.workflow_id)}</span>}
          detail={row.error || <span className={styles.mono}>{row.workflow_id}</span>}
        />
      ),
    },
    {
      id: 'status',
      header: 'Status',
      kind: 'pill',
      width: 132,
      cell: (row) => {
        const { label, tone } = triggerState(row.status);
        return <StatusPill tone={tone}>{label}</StatusPill>;
      },
    },
    {
      id: 'transaction_id',
      header: 'Transaction',
      width: 320,
      cell: (row) => (
        <span className={styles.mono} title={row.transaction_id}>
          {row.transaction_id}
        </span>
      ),
    },
    {
      id: 'created_at',
      header: 'Triggered',
      width: 140,
      cell: (row) => <When at={row.created_at} />,
    },
  ];
  return (
    <PagedTable
      tour="activity-list"
      label="Activity"
      noun="triggers"
      query={query}
      page={page}
      place={path}
      columns={columns}
      rowName={(row) => name(row.workflow_id)}
      rowHref={(row) => hrefOf('workflow-run', { id: row.id })}
      filtered={narrowed}
      toolbar={<ActivityToolbar view="triggers" loading={query.isPlaceholderData} />}
      onClear={clearActivity}
      nothingFound={{
        title: 'No trigger matches',
        text: 'A transaction ID has to match in full. Take a filter away to see more.',
        clear: 'Show every trigger',
      }}
      empty={
        <EmptyState
          headingLevel={2}
          picture={<EmptyPicture name="events" />}
          title="Nothing was triggered yet"
          action={
            <Button size="sm" variant="outline" href="/workflows">
              Open workflows
            </Button>
          }
        >
          Trigger a workflow from your product, or test one in its editor. Each trigger shows up
          here.
        </EmptyState>
      }
    />
  );
}

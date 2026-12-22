'use client';

import { Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { shortMoment } from '../campaign-model';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { TableTitle } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { ListTable, writeAddress, type ListColumn } from '../sending-list';
import { Quiet, ReadOnly } from '../sending-parts';
import { channelsWithout, connectHref } from '../workflows/readiness';
import { isMessage, kindName } from '../workflows/steps';
import styles from './people.module.css';
import type { Integration } from './providers';
import { CreateWorkflow } from './workflow-create';

const most = 100;
const channelsOf = ({ definition }: WorkflowRow) => [
  ...new Set(definition.steps.filter(({ type }) => isMessage(type)).map(({ type }) => type)),
];
const runsHref = (workflow: string, status = '') =>
  hrefOf('workflow-run', { filter: { view: 'people', workflow, status } });

export type Health = {
  workflow_id: string;
  runs: number;
  completed: number;
  failed: number;
  running: number;
  last_run_at: string | null;
};
type Row = WorkflowRow & { health?: Health; missing: string[] };

function RunCounts({ row: { identifier, health } }: { row: Row }) {
  if (!health?.runs) return <span className={styles.none}>No runs</span>;
  const { runs, failed, running, last_run_at } = health;
  return (
    <TableTitle
      title={
        <span className={styles.counts}>
          <TextLink variant="quiet" href={runsHref(identifier)}>
            {`${runs.toLocaleString('en-US')} ${runs === 1 ? 'run' : 'runs'}`}
          </TextLink>
          {failed > 0 ? (
            <TextLink
              variant="quiet"
              className={styles.failed}
              href={runsHref(identifier, 'failed')}
            >
              {`${failed.toLocaleString('en-US')} failed`}
            </TextLink>
          ) : (
            running > 0 && (
              <TextLink variant="quiet" href={runsHref(identifier, 'running')}>
                {`${running.toLocaleString('en-US')} going on`}
              </TextLink>
            )
          )}
        </span>
      }
      detail={last_run_at && `Last ${shortMoment(last_run_at)}`}
    />
  );
}

const columns: ListColumn<Row>[] = [
  {
    id: 'name',
    header: 'Workflow',
    sortable: true,
    read: (row) => row.definition.name,
    cell: (row) => (
      <TableTitle
        title={<span title={row.definition.name}>{row.definition.name}</span>}
        detail={<span className={styles.mono}>{row.identifier}</span>}
      />
    ),
  },
  {
    id: 'channels',
    header: 'Channels',
    width: 200,
    cell: (row) => {
      const channels = channelsOf(row);
      const text = channels.map(kindName).join(', ');
      return channels.length ? (
        <TableTitle
          title={
            <span title={text} className={styles.plainTitle}>
              {text}
            </span>
          }
          detail={
            row.missing.length > 0 && (
              <TextLink
                variant="quiet"
                className={styles.warned}
                href={connectHref(row.missing[0]!)}
              >
                {`No ${row.missing.map(kindName).join(', ')} provider`}
              </TextLink>
            )
          }
        />
      ) : (
        <span className={styles.none}>
          {row.definition.steps.length ? 'Sends no message' : 'No steps yet'}
        </span>
      );
    },
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 120,
    sortable: true,
    read: (row) => (row.definition.active ? 'Active' : 'Inactive'),
    cell: (row) => (
      <StatusPill tone={row.definition.active ? 'sage' : 'neutral'}>
        {row.definition.active ? 'Active' : 'Inactive'}
      </StatusPill>
    ),
  },
  {
    id: 'health',
    header: 'Last 7 days',
    width: 200,
    sortable: true,
    firstSort: 'descending',
    read: ({ health }) => (health ? health.failed * 1e9 + health.runs : -1),
    cell: (row) => <RunCounts row={row} />,
  },
  {
    id: 'updated_at',
    header: 'Last change',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    read: (row) => Date.parse(row.updated_at),
    cell: (row) => (
      <time dateTime={row.updated_at} className={styles.time}>
        {shortMoment(row.updated_at)}
      </time>
    ),
  },
];

export function Workflows({ editable }: { editable: boolean }) {
  const query = useApi<{ data: WorkflowRow[] }>(`workflows?limit=${most}`);
  const healths = useApi<{ data: Health[] }>('platform/workflows/health?days=7', 30000);
  const integrations = useApi<{ data: Integration[] }>('integrations');
  const params = useSearchParams();
  const status = params.get('status') ?? '';
  const creating = editable && params.get('create') === '1';
  const setCreating = (open: boolean) => writeAddress('', { create: open ? '1' : '' });
  const ran = new Map(healths.data?.data.map((health) => [health.workflow_id, health]));
  const rows = (query.data?.data ?? []).map((row): Row => ({
    ...row,
    health: ran.get(row.identifier),
    missing: integrations.data ? channelsWithout(channelsOf(row), integrations.data.data) : [],
  }));
  const active = rows.filter(({ definition }) => definition.active).length;
  const show = (next: string) => writeAddress('', { status: next, page: '' });
  return (
    <PageBody>
      <PageHeader
        title="Workflows"
        description="Each workflow turns one event in your product into messages on the right channels."
        primary={
          editable
            ? {
                label: 'Create workflow',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setCreating(true),
              }
            : undefined
        }
      />
      {!editable && (
        <ReadOnly>
          Workflows are read-only here. Change them in Development with the editor, admin or owner
          role, then publish them to Production.
        </ReadOnly>
      )}
      <ListTable
        tour="workflows-list"
        label="Workflows"
        noun="workflows"
        lines={2}
        query={query}
        rows={query.data && rows}
        columns={healths.data ? columns : columns.filter(({ id }) => id !== 'health')}
        rowId={(row) => row.id}
        rowName={(row) => row.definition.name}
        rowHref={(row) => hrefOf('workflow', { id: row.identifier })}
        firstSort={{ column: 'updated_at', direction: 'descending' }}
        searchLabel="Search workflows"
        searchText={({ identifier, definition }) =>
          [definition.name, identifier, ...definition.tags].join(' ')
        }
        keep={({ definition }) => !status || definition.active === (status === 'active')}
        filtered={Boolean(status)}
        onClearFilters={() => show('')}
        filters={
          rows.length > 0 && (
            <FilterChips label="Status">
              {[
                ['', 'All', rows.length],
                ['active', 'Active', active],
                ['inactive', 'Inactive', rows.length - active],
              ].map(([value, label, count]) => (
                <FilterChip
                  key={value}
                  selected={status === value}
                  count={count as number}
                  onSelectedChange={(on) => show(on ? String(value) : '')}
                >
                  {label}
                </FilterChip>
              ))}
            </FilterChips>
          )
        }
        empty={
          <EmptyState
            headingLevel={2}
            picture={<EmptyPicture name="campaigns" />}
            title="Create your first workflow"
            action={
              editable && (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
                  Create a workflow
                </Button>
              )
            }
          >
            Start from an example or from nothing. Your product then triggers it with one call.
          </EmptyState>
        }
      />
      {rows.length >= most && (
        <Quiet>This list holds {most} workflows. Search and counts cover those only.</Quiet>
      )}
      <CreateWorkflow open={creating} onOpenChange={setCreating} />
    </PageBody>
  );
}

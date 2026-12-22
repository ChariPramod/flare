'use client';

import { useSearchParams } from 'next/navigation';
import { useApi, type WorkflowRow } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Button } from '../ds/button';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import {
  CursorList,
  cursorSize,
  readPage,
  useTyped,
  writeAddress,
  type CursorPage,
} from '../sending-list';
import { ProblemBanner, When, words } from '../sending-parts';
import { RunStatusPill } from '../workflows/run-steps';
import { errorOf, runStatuses, type RunSummary } from '../workflows/run-text';
import { EventList } from './event-list';
import { PagedTable, pageSize } from './paged-table';
import styles from './people.module.css';
import { RunDetail, TriggerDetail } from './run-detail';
import { runHref } from './run-list';
import { triggerState, triggerStates, type Trigger } from './triggers';

const everyWorkflow = 'every';

export function ActivityPage({ id, writable = true }: { id?: string; writable?: boolean }) {
  const params = useSearchParams();
  const workflow = params.get('workflow') ?? '';
  if (!id) return <ActivityList />;
  return workflow ? (
    <RunDetail key={id} id={id} workflow={workflow} writable={writable} />
  ) : (
    <TriggerDetail key={id} id={id} writable={writable} />
  );
}

function ActivityList() {
  const params = useSearchParams();
  const asked = params.get('view');
  const view = asked === 'people' || asked === 'events' ? asked : 'triggers';
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const known = workflows.data?.data ?? [];
  const named = params.get('workflow') ?? '';
  const workflow = named || (view === 'people' ? (known[0]?.identifier ?? '') : '');
  const name = (key: string) =>
    known.find(({ identifier }) => identifier === key)?.definition.name ?? key;
  const choice = (
    <Select
      aria-label="Workflow"
      size="sm"
      className={styles.pick}
      value={workflow || everyWorkflow}
      onValueChange={(value) =>
        writeAddress('', { workflow: value === everyWorkflow ? '' : value, page: '', after: '' })
      }
    >
      {view === 'triggers' && <SelectItem value={everyWorkflow}>Every workflow</SelectItem>}
      {[...new Set([...(workflow ? [workflow] : []), ...known.map((row) => row.identifier)])].map(
        (key) => (
          <SelectItem key={key} value={key}>
            {name(key)}
          </SelectItem>
        ),
      )}
    </Select>
  );
  return (
    <PageBody>
      <PageHeader
        title="Activity feed"
        description={
          view === 'events'
            ? 'Everything that happened in this environment, and who or what did it.'
            : 'Follow a notification from its trigger to each person, and see why someone did not get it.'
        }
        controls={
          <Segmented
            label="Show"
            value={view}
            onValueChange={(next) =>
              writeAddress(
                '',
                {
                  view: next === 'triggers' ? '' : next,
                  ...{ status: '', page: '', after: '', q: '', kind: '' },
                },
                'push',
              )
            }
          >
            <Segment value="triggers">Triggers</Segment>
            <Segment value="people">People</Segment>
            <Segment value="events">Events</Segment>
          </Segmented>
        }
      />
      <ProblemBanner
        title="The workflow names did not load"
        error={workflows.error}
        busy={workflows.isFetching}
        onRetry={() => void workflows.refetch()}
      />
      {view === 'events' ? (
        <EventList />
      ) : view === 'triggers' ? (
        <Triggers workflow={workflow} name={name} choice={choice} />
      ) : workflow || workflows.isPending ? (
        <Runs workflow={workflow} choice={choice} />
      ) : (
        <EmptyState
          headingLevel={2}
          picture={<EmptyPicture name="events" />}
          title="There is no workflow yet"
          action={
            <Button size="sm" variant="outline" href="/workflows">
              Open workflows
            </Button>
          }
        >
          As soon as a workflow runs, you see here how it went for each person.
        </EmptyState>
      )}
    </PageBody>
  );
}

const transactionColumn = {
  id: 'transaction_id',
  header: 'Transaction',
  width: 320,
  cell: (row: { transaction_id: string }) => (
    <span className={styles.mono} title={row.transaction_id}>
      {row.transaction_id}
    </span>
  ),
};

function Triggers({
  workflow,
  name,
  choice,
}: {
  workflow: string;
  name: (key: string) => string;
  choice: React.ReactNode;
}) {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const status = params.get('status') ?? '';
  const transaction = params.get('q') ?? '';
  const [text, type] = useTyped(transaction, (q) => writeAddress('', { q, page: '' }));
  const search = new URLSearchParams({
    limit: String(pageSize),
    page: String(page),
    ...(workflow && { workflow }),
    ...(status && { status }),
    ...(transaction && { transactionId: transaction }),
  });
  const query = useApi<{ data: Trigger[] }>(`activity?${search}`, 5000, true);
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
    transactionColumn,
    {
      id: 'created_at',
      header: 'Triggered',
      width: 140,
      cell: (row) => <When at={row.created_at} />,
    },
  ];
  return (
    <PagedTable
      label="Activity"
      noun="triggers"
      query={query}
      page={page}
      place={String(search)}
      columns={columns}
      rowName={(row) => name(row.workflow_id)}
      rowHref={(row) => `/activity/${row.id}`}
      filtered={Boolean(workflow || status || transaction)}
      toolbar={
        <TableToolbar
          search={
            <TableSearch
              label="Find a transaction ID"
              value={text}
              onValueChange={type}
              loading={query.isPlaceholderData}
            />
          }
        >
          {choice}
          <Select
            aria-label="Status"
            size="sm"
            className={styles.pick}
            value={status || 'any'}
            onValueChange={(value) =>
              writeAddress('', { status: value === 'any' ? '' : value, page: '' })
            }
          >
            <SelectItem value="any">Any status</SelectItem>
            {triggerStates.map((value) => (
              <SelectItem key={value} value={value}>
                {triggerState(value).label}
              </SelectItem>
            ))}
          </Select>
        </TableToolbar>
      }
      onClear={() => {
        type('');
        writeAddress('', { q: '', status: '', workflow: '', page: '' });
      }}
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

function Runs({ workflow, choice }: { workflow: string; choice: React.ReactNode }) {
  const params = useSearchParams();
  const status = params.get('status') ?? '';
  const person = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const [text, type] = useTyped(person, (q) => writeAddress('', { q, after: '' }));
  const search = new URLSearchParams({
    limit: String(cursorSize),
    ...(status && { status }),
    ...(person && { subscriber_id: person }),
    ...(after && { after }),
  });
  const query = useApi<CursorPage<RunSummary>>(
    `platform/workflows/${encodeURIComponent(workflow)}/runs?${search}`,
    5000,
    true,
  );
  const columns: TableColumn<RunSummary>[] = [
    {
      id: 'person',
      header: 'Person',
      cell: (row) => (
        <TableTitle
          title={<span title={row.subscriber_id}>{row.subscriber_id}</span>}
          detail={errorOf(row.error)?.message.replaceAll('`', '')}
        />
      ),
    },
    {
      id: 'status',
      header: 'Status',
      kind: 'pill',
      width: 160,
      cell: (row) => <RunStatusPill run={row} />,
    },
    {
      id: 'next',
      header: 'Next step',
      width: 140,
      cell: (row) => <When at={row.next_step_at} />,
    },
    {
      id: 'created_at',
      header: 'Started',
      width: 140,
      cell: (row) => <When at={row.created_at} />,
    },
  ];
  return (
    <CursorList
      label="Runs"
      noun="runs"
      query={query}
      place={`${workflow}/${search}`}
      after={after}
      onTurn={(next) => writeAddress('', { after: next }, 'push')}
      columns={columns}
      rowName={(row) => row.subscriber_id}
      rowHref={runHref}
      filtered
      toolbar={
        <TableToolbar
          search={
            <TableSearch
              label="Find a subscriber ID"
              value={text}
              onValueChange={type}
              loading={query.isPlaceholderData}
            />
          }
        >
          {choice}
          <Select
            aria-label="Status"
            size="sm"
            className={styles.pick}
            value={status || 'any'}
            onValueChange={(value) =>
              writeAddress('', { status: value === 'any' ? '' : value, after: '' })
            }
          >
            <SelectItem value="any">Any status</SelectItem>
            {runStatuses.map((value) => (
              <SelectItem key={value} value={value}>
                {words(value)}
              </SelectItem>
            ))}
          </Select>
        </TableToolbar>
      }
      nothingFound={
        person || status || after ? (
          <EmptyState
            kind="no-results"
            picture={<EmptyPicture name="search" />}
            title="No run matches"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  type('');
                  writeAddress('', { q: '', status: '', after: '' });
                }}
              >
                Show every run
              </Button>
            }
          >
            A subscriber ID has to match in full. If this person never shows up, the workflow was
            not triggered for them.
          </EmptyState>
        ) : (
          <EmptyState
            picture={<EmptyPicture name="events" />}
            title="This workflow has not run yet"
          >
            Trigger it for someone and you see here how it went for them.
          </EmptyState>
        )
      }
      empty={null}
    />
  );
}

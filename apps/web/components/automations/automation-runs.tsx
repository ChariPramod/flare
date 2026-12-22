'use client';

import { Zap } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { date, useApi } from '../../lib/api';
import { connectedFilter } from '../../lib/connections';
import { shortMoment } from '../campaign-model';
import { ConnectedFilters } from '../connected-filters';
import { Button } from '../ds/button';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { CursorList, cursorSize, useTyped, writeAddress, type CursorPage } from '../sending-list';
import { RunStatusPill } from '../workflows/run-steps';
import { runStatuses } from '../workflows/run-text';
import table from '../workflows/runs-panel.module.css';
import { AutomationRunDrawer } from './automation-run';
import { runsPath, type RunRow } from './run-text';
import type { Definition } from './sequence';

const names: Record<string, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
const whoIs = ({ contact }: RunRow) => contact.email ?? contact.id ?? 'A deleted contact';
const waitsUntil = ({ status, next_step_at }: RunRow) =>
  status === 'running' && next_step_at && Date.parse(next_step_at) > Date.now()
    ? next_step_at
    : null;

export function AutomationRuns({
  id,
  definition,
  writable,
  onTest,
}: {
  id: string;
  definition: Definition;
  writable: boolean;
  onTest: () => void;
}) {
  const params = useSearchParams();
  const status = runStatuses.find((value) => value === params.get('status')) ?? '';
  const q = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const connected = connectedFilter(params, ['contact_id']);
  const [typed, type] = useTyped(q, (next) =>
    writeAddress('', { q: next.slice(0, 100), after: '' }),
  );
  const search = new URLSearchParams({
    limit: String(cursorSize),
    ...(status && { status }),
    ...(q && { q }),
    ...connected,
    ...(after && { after }),
  });
  const query = useApi<CursorPage<RunRow>>(`${runsPath(id)}?${search}`, 3000, true);
  const stepNames = new Map(definition.steps.map((step) => [step.id, step.name]));
  const choose = (value: string) => writeAddress('', { status: value, after: '' });
  const clear = () => {
    type('');
    writeAddress('', { q: '', status: '', contact_id: '', after: '' });
  };
  const where = (run: RunRow) => {
    if (run.error) return run.error;
    const step = run.current_step && (stepNames.get(run.current_step) ?? run.current_step);
    const until = waitsUntil(run);
    return step ? `${step}${until ? `, until ${shortMoment(until)}` : ''}` : '';
  };
  const columns: TableColumn<RunRow>[] = [
    {
      id: 'contact',
      header: 'Contact',
      cell: (run) => <TableTitle title={<span title={whoIs(run)}>{whoIs(run)}</span>} />,
    },
    {
      id: 'status',
      header: 'Status',
      kind: 'pill',
      width: 140,
      cell: (run) => (
        <RunStatusPill
          run={{
            status: run.status,
            next_step_at: waitsUntil(run),
          }}
        />
      ),
    },
    {
      id: 'step',
      header: 'Now at',
      width: 320,
      cell: (run) => (
        <span className={table.next} title={where(run)}>
          {where(run)}
        </span>
      ),
    },
    {
      id: 'started',
      header: 'Started',
      width: 148,
      cell: (run) => (
        <time dateTime={run.created_at} title={date(run.created_at)} className={table.time}>
          {run.created_at ? shortMoment(run.created_at) : ''}
        </time>
      ),
    },
  ];
  return (
    <div className={table.panel}>
      <CursorList
        label="Runs of this automation"
        noun="runs"
        query={query}
        place={String(search)}
        after={after}
        onTurn={(next) => writeAddress('', { after: next }, 'push')}
        columns={columns}
        rowName={(run) => `the run for ${whoIs(run)}`}
        onRowOpen={(run) => writeAddress('', { run: run.id })}
        filtered={Boolean(status || q || connected.contact_id || after)}
        toolbar={
          <TableToolbar
            search={
              <TableSearch
                label="Find an address"
                value={typed}
                onValueChange={type}
                loading={query.isPlaceholderData}
              />
            }
          >
            <FilterChips label="Status of the run">
              <FilterChip selected={!status} onSelectedChange={() => choose('')}>
                All
              </FilterChip>
              {runStatuses.map((value) => (
                <FilterChip
                  key={value}
                  selected={value === status}
                  onSelectedChange={(on) => choose(on ? value : '')}
                >
                  {names[value]}
                </FilterChip>
              ))}
            </FilterChips>
            <ConnectedFilters
              filter={connected}
              onRemove={(key) => writeAddress('', { [key]: '', after: '' })}
            />
          </TableToolbar>
        }
        nothingFound={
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
            Try another status or another address.
          </EmptyState>
        }
        empty={
          <EmptyState
            picture={<EmptyPicture name="events" />}
            title="Nobody went through this automation yet"
            action={
              <Button
                variant="primary"
                size="sm"
                leading={<Zap size={16} aria-hidden="true" />}
                onClick={onTest}
              >
                Test it now
              </Button>
            }
          >
            A run starts for a contact each time <code>{definition.trigger}</code> arrives.
          </EmptyState>
        }
      />
      <AutomationRunDrawer
        id={params.get('run')}
        writable={writable}
        onOpen={(run) => writeAddress('', { run })}
        onClose={() => writeAddress('', { run: '' })}
      />
    </div>
  );
}

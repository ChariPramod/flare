'use client';

import { Zap } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, useApi } from '../../lib/api';
import { shortMoment } from '../campaign-model';
import { Button } from '../ds/button';
import { DataTable, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { Pagination } from '../ds/pagination';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { useArrivals, writeAddress } from '../sending-list';
import { message, ProblemBanner } from '../sending-parts';
import { RunStatusPill } from '../workflows/run-steps';
import { runStatuses } from '../workflows/run-text';
import table from '../workflows/runs-panel.module.css';
import { AutomationRunDrawer } from './automation-run';
import { publicStatus, type RunRow } from './run-text';
import type { Definition } from './sequence';

const pageSize = 25;
const newest = 100;
const names: Record<string, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
const whoIs = (run: RunRow) => run.email ?? run.contact_id;
const isWaiting = ({ status, next_step_at }: RunRow) =>
  status === 'waiting' && next_step_at && Date.parse(next_step_at) > Date.now();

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
  const [typed, setTyped] = useState('');
  const [wanted, setPage] = useState(1);
  const query = useApi<RunRow[]>(`automation-runs?automation_id=${id}`, 3000);
  const all = query.data ?? [];
  const text = typed.trim().toLowerCase();
  const found = all.filter(
    (run) =>
      (!status || publicStatus(run.status) === status) && whoIs(run).toLowerCase().includes(text),
  );
  const page = Math.min(wanted, Math.max(1, Math.ceil(found.length / pageSize)));
  const rows = found.slice((page - 1) * pageSize, page * pageSize);
  const arrived = useArrivals(query.data, (run) => run.id);
  const stepNames = new Map(definition.steps.map((step) => [step.id, step.name]));
  const filtered = Boolean(status || text);
  const choose = (value: string) => {
    setPage(1);
    writeAddress('', { status: value });
  };
  const clear = () => {
    setTyped('');
    choose('');
  };
  const retry = () => void query.refetch();
  const where = (run: RunRow) => {
    if (run.error) return run.error;
    const step = run.current_step && (stepNames.get(run.current_step) ?? run.current_step);
    if (!step) return '';
    return isWaiting(run) ? `${step}, until ${shortMoment(run.next_step_at!)}` : step;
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
            status: publicStatus(run.status),
            next_step_at: isWaiting(run) ? run.next_step_at : null,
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
      {query.error && all.length > 0 && (
        <ProblemBanner
          title="These runs may be out of date"
          error={query.error}
          busy={query.isFetching}
          onRetry={retry}
        />
      )}
      <DataTable
        label="Runs of this automation"
        noun="runs"
        columns={columns}
        rows={rows}
        rowId={(run) => run.id}
        rowName={(run) => `the run for ${whoIs(run)}`}
        onRowOpen={(run) => writeAddress('', { run: run.id })}
        total={found.length}
        loading={query.isPending}
        arrived={arrived}
        toolbar={
          (query.isPending || all.length > 0) && (
            <TableToolbar
              search={
                <TableSearch
                  label="Find a contact"
                  value={typed}
                  onValueChange={(next) => {
                    setPage(1);
                    setTyped(next);
                  }}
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
          ) : filtered && all.length ? (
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
              {all.length === newest
                ? `This looks through the newest ${newest} runs.`
                : 'Try another status or another address.'}
            </EmptyState>
          ) : (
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
          )
        }
        footer={
          found.length > pageSize ? (
            <Pagination
              page={page}
              total={found.length}
              pageSize={pageSize}
              onPageChange={setPage}
            />
          ) : undefined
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

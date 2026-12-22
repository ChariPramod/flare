'use client';

import { useSearchParams } from 'next/navigation';
import type { ApiCall } from '../../lib/request-code';
import { useApi, type WorkflowRow } from '../../lib/api';
import { connectedFilter } from '../../lib/connections';
import { ConnectedFilters } from '../connected-filters';
import { Select, SelectItem } from '../ds/select';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { cursorSize, readPage, useTyped, writeAddress } from '../sending-list';
import { words } from '../sending-parts';
import { runStatuses } from '../workflows/run-text';
import { kindName } from '../workflows/steps';
import { pageSize } from './paged-table';
import styles from './people.module.css';
import { PersonPicker } from './person-picker';
import { allChannels } from './preference-grid';
import { triggerState, triggerStates } from './triggers';

export type ActivityView = 'triggers' | 'people' | 'events';
const any = 'any';
const first = { page: '', after: '' };
const names = ['workflow', 'subscriber', 'status', 'channel', 'topic', 'integration', 'q'] as const;
const connected = { topic: 'topic', integration: 'integration' } as const;

export const clearActivity = () =>
  writeAddress('', { ...Object.fromEntries(names.map((name) => [name, ''])), ...first });

export function useWorkflowNames() {
  const query = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const rows = query.data?.data ?? [];
  return {
    query,
    rows,
    name: (key: string) =>
      rows.find(({ identifier }) => identifier === key)?.definition.name ?? key,
  };
}

export function useActivityFilter() {
  const params = useSearchParams();
  const read = (name: (typeof names)[number]) => params.get(name) ?? '';
  const known = (states: readonly string[]) =>
    states.includes(read('status')) ? read('status') : '';
  const narrowed = names.some(read);
  const page = readPage(params.get('page') ?? '');
  const after = params.get('after') ?? '';
  const triggers: ApiCall = {
    path: '/v1/activity',
    query: {
      limit: pageSize,
      page,
      workflow: read('workflow'),
      subscriber: read('subscriber'),
      status: known(triggerStates),
      transactionId: read('q'),
    },
  };
  const runs: ApiCall = {
    path: '/workflows/runs',
    query: {
      limit: cursorSize,
      workflow_id: read('workflow'),
      subscriber_id: read('subscriber'),
      status: known(runStatuses),
      channel: read('channel'),
      topic: read('topic'),
      integration: read('integration'),
      transaction_id: read('q'),
      after,
    },
  };
  return { read, known, narrowed, page, after, triggers, runs };
}

export function ActivityToolbar({
  view,
  loading,
}: {
  view: 'triggers' | 'people';
  loading: boolean;
}) {
  const params = useSearchParams();
  const { read, known } = useActivityFilter();
  const workflows = useWorkflowNames();
  const workflow = read('workflow');
  const change = (name: (typeof names)[number], value: string) =>
    writeAddress('', { [name]: value === any ? '' : value, ...first });
  const [text, type] = useTyped(read('q'), (q) => change('q', q));
  const states = view === 'triggers' ? triggerStates : runStatuses;
  return (
    <TableToolbar
      search={
        <TableSearch
          label="Find a transaction ID"
          value={text}
          onValueChange={type}
          loading={loading}
        />
      }
    >
      <Select
        aria-label="Workflow"
        size="sm"
        className={styles.pick}
        value={workflow || any}
        onValueChange={(value) => change('workflow', value)}
      >
        <SelectItem value={any}>Every workflow</SelectItem>
        {[
          ...new Set([
            ...(workflow ? [workflow] : []),
            ...workflows.rows.map(({ identifier }) => identifier),
          ]),
        ].map((key) => (
          <SelectItem key={key} value={key}>
            {workflows.name(key)}
          </SelectItem>
        ))}
      </Select>
      <PersonPicker value={read('subscriber')} onChoose={(id) => change('subscriber', id)} />
      <Select
        aria-label="Status"
        size="sm"
        className={styles.pick}
        value={known(states) || any}
        onValueChange={(value) => change('status', value)}
      >
        <SelectItem value={any}>Any status</SelectItem>
        {states.map((value) => (
          <SelectItem key={value} value={value}>
            {view === 'triggers' ? triggerState(value).label : words(value)}
          </SelectItem>
        ))}
      </Select>
      {view === 'people' && (
        <Select
          aria-label="Channel"
          size="sm"
          className={styles.pick}
          value={read('channel') || any}
          onValueChange={(value) => change('channel', value)}
        >
          <SelectItem value={any}>Any channel</SelectItem>
          {allChannels.map((value) => (
            <SelectItem key={value} value={value}>
              {kindName(value)}
            </SelectItem>
          ))}
        </Select>
      )}
      {view === 'people' && (
        <ConnectedFilters
          filter={connectedFilter(params, Object.keys(connected))}
          kinds={connected}
          onRemove={(key) => change(key as keyof typeof connected, '')}
        />
      )}
    </TableToolbar>
  );
}

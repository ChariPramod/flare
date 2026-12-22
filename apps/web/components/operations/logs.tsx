'use client';
import { Code, Download, Radio } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, duration, useApi } from '../../lib/api';
import { ApiRequestDialog } from '../api-request';
import { Badge, StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { TableTitle } from '../ds/data-table';
import { DateRangePicker } from '../ds/date-picker';
import { localToday } from '../ds/dates';
import { Drawer, DrawerContent } from '../ds/drawer';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { TableSearch } from '../ds/table-toolbar';
import { useArrivals, useTyped, writeAddress } from '../sending-list';
import { useAddressItem } from './address';
import { LogErrors } from './log-errors';
import { changeLogs as change, LogFilters, SourceSelect, StatusCode } from './log-parts';
import { logFields, logPageSize, readLogQuery, statusClasses } from './log-query';
import { LogFace } from './log-view';
import styles from './operations.module.css';
import { ServerTable } from './server-table';

type RequestLog = {
  id: string;
  key_id: string | null;
  key_name?: string | null;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  created_at: string;
  response_body: unknown;
};
const liveSeconds = 2;
const idOf = ({ id }: RequestLog) => id;

async function download(params: URLSearchParams) {
  const response = await fetch(`/api/logs/export?${params}`);
  if (!response.ok) throw new Error('The export failed. Try again.');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'flare-requests.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LogList({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const errors = params.get('view') === 'errors';
  const item = useAddressItem('log');
  const { request, shared } = readLogQuery(params);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <PageBody>
      <PageHeader
        title="Request logs"
        description="Every request your code made, and what Flare answered. Credentials and large bodies are removed."
        actions={[
          { label: 'API request', icon: <Code size={16} />, onSelect: () => setAsking(true) },
          ...(errors
            ? []
            : [
                {
                  label: 'Export CSV',
                  icon: <Download size={16} />,
                  loading: saving,
                  onSelect: () => {
                    setSaving(true);
                    setProblem('');
                    download(request)
                      .catch((error: Error) => setProblem(error.message))
                      .finally(() => setSaving(false));
                  },
                },
              ]),
        ]}
        controls={
          <Segmented
            label="Show"
            value={errors ? 'errors' : 'requests'}
            data-tour="logs-view"
            onValueChange={(view) =>
              writeAddress(
                '',
                {
                  view: view === 'errors' ? view : '',
                  ...Object.fromEntries(
                    ['q', 'page', 'live', 'status_class', 'method', 'status'].map((name) => [
                      name,
                      '',
                    ]),
                  ),
                },
                'push',
              )
            }
          >
            <Segment value="requests">Requests</Segment>
            <Segment value="errors">Errors</Segment>
          </Segmented>
        }
      />
      {problem && <Banner tone="red">{problem}</Banner>}
      {errors ? <LogErrors onOpen={item.show} /> : <Requests onOpen={item.show} />}
      <Drawer open={item.open} onOpenChange={(open) => !open && item.close()}>
        <DrawerContent>
          {item.id && <LogFace key={item.id} id={item.id} writable={writable} onOpen={item.show} />}
        </DrawerContent>
      </Drawer>
      <ApiRequestDialog
        open={asking}
        onOpenChange={setAsking}
        title="Read these logs with the API"
        call={
          errors
            ? { path: '/logs/errors', query: { ...shared, source: undefined } }
            : {
                path: '/logs',
                query: {
                  ...shared,
                  source: undefined,
                  ...(request.has('status_class') && {
                    status: `${request.get('status_class')}xx`,
                  }),
                  limit: logPageSize,
                },
              }
        }
      />
    </PageBody>
  );
}

const reasonOf = ({ status, response_body: body }: RequestLog) =>
  status >= 400 && body && typeof body === 'object' && 'message' in body
    ? String(body.message).replaceAll('`', '')
    : '';

function Requests({ onOpen }: { onOpen: (id: string) => void }) {
  const params = useSearchParams();
  const { page, search, group, range, chosen, byKey, source, request, live, filtered } =
    readLogQuery(params);
  const [typed, type] = useTyped(search, (q) => change({ q }));
  const query = useApi<{ data: RequestLog[] }>(
    `logs?${request}`,
    live ? liveSeconds * 1000 : 10000,
    true,
  );
  const rows = query.data?.data;
  const arrived = useArrivals(query.isPlaceholderData ? undefined : rows, idOf, String(request));
  const clear = () => {
    type('');
    change({
      ...Object.fromEntries(logFields.map((name) => [name, ''])),
      ...{ q: '', status_class: '', from: '', to: '' },
    });
  };
  const everything = source !== 'all' && !byKey && (
    <Button size="sm" variant="outline" onClick={() => change({ source: 'all' })}>
      Look at everything
    </Button>
  );
  return (
    <ServerTable<RequestLog>
      tour="logs-list"
      title="Requests"
      action={
        <FilterChip
          data-tour="logs-live"
          icon={<Radio size={14} aria-hidden="true" />}
          selected={live}
          onSelectedChange={(on) => change({ live: on ? '1' : '' })}
        >
          Follow live
        </FilterChip>
      }
      query={query}
      rows={rows}
      page={page}
      pageSize={logPageSize}
      noun="requests"
      lines={2}
      rowId={idOf}
      rowName={({ method, path }) => `${method} ${path}`}
      onRowOpen={({ id }) => onOpen(id)}
      arrived={arrived}
      search={
        <TableSearch
          label="Search request ID or address"
          value={typed}
          loading={query.isPlaceholderData}
          onValueChange={type}
        />
      }
      filters={
        <>
          <SourceSelect source={source} disabled={byKey} />
          <FilterChips label="Status">
            {['', ...statusClasses].map((value) => (
              <FilterChip
                key={value}
                selected={group === value}
                onSelectedChange={(on) => change({ status_class: on ? value : '' })}
              >
                {value ? `${value}xx` : 'All'}
              </FilterChip>
            ))}
          </FilterChips>
          <span className={styles.days}>
            <DateRangePicker
              size="sm"
              tone="surface"
              label="Requests between"
              placeholder="Any date"
              value={range}
              max={localToday()}
              onValueChange={({ start, end }) => change({ from: start, to: end })}
            />
          </span>
          <LogFilters chosen={chosen} />
          {filtered && (
            <Button size="sm" variant="ghost" onClick={clear}>
              Clear all
            </Button>
          )}
        </>
      }
      note={
        live && (
          <p className={styles.live}>
            <StatusPill tone="sage" live>
              Live
            </StatusPill>
            Asks for new requests every {liveSeconds} seconds while this tab is in front.
          </p>
        )
      }
      filtered={filtered}
      onClear={clear}
      elsewhere={everything}
      empty={
        <EmptyState
          picture={<EmptyPicture name="events" />}
          title={source === 'dashboard' ? 'No requests from the dashboard' : 'No requests yet'}
          action={source === 'key' ? everything : undefined}
        >
          {source === 'key'
            ? 'Each request your code sends with an API key gets a row here within seconds. The dashboard’s own requests are left out.'
            : 'Each request to the API gets a row here within seconds.'}
        </EmptyState>
      }
      columns={[
        {
          id: 'request',
          header: 'Request',
          cell: (log) => (
            <TableTitle
              title={
                <span className={styles.request}>
                  <Badge>{log.method}</Badge>
                  <code title={log.path}>{log.path}</code>
                </span>
              }
              detail={<span title={reasonOf(log) || log.id}>{reasonOf(log) || log.id}</span>}
            />
          ),
        },
        {
          id: 'status',
          header: 'Status',
          kind: 'pill',
          width: 104,
          cell: ({ status }) => <StatusCode status={status} />,
        },
        {
          id: 'from',
          header: 'Sent with',
          width: 168,
          cell: ({ key_id, key_name }) => {
            const name = key_id ? (key_name ?? 'An API key') : 'The dashboard';
            return <span title={name}>{name}</span>;
          },
        },
        {
          id: 'latency',
          header: 'Took',
          kind: 'number',
          width: 96,
          cell: ({ latency_ms }) => duration(latency_ms),
        },
        {
          id: 'time',
          header: 'Time',
          width: 152,
          cell: ({ created_at }) => <time dateTime={created_at}>{date(created_at)}</time>,
        },
      ]}
    />
  );
}

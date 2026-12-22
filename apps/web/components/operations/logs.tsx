'use client';
import { Download } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError, date, duration, pretty, useApi } from '../../lib/api';
import { Badge, StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { DateRangePicker } from '../ds/date-picker';
import { localToday } from '../ds/dates';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from '../ds/drawer';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { Filters, type FilterField } from '../ds/filters';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TableSearch } from '../ds/table-toolbar';
import { TableTitle } from '../ds/data-table';
import { ReadError } from '../monitoring/parts';
import { PageTrail } from '../page-trail';
import { readPage, useTyped, writeAddress } from '../sending-list';
import { NotFound } from '../sending-parts';
import { rangeTimes, readRange, useAddressItem } from './address';
import { latest, readFilters } from './filters';
import styles from './operations.module.css';
import { ServerTable } from './server-table';

type RequestLog = {
  id: string;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  key_id: string | null;
  request_body: unknown;
  response_body: unknown;
  created_at: string;
};
const pageSize = 25;
const classes = ['2', '3', '4', '5'];
const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const is = [{ value: 'is', label: 'is' }];
const fields: FilterField[] = [
  {
    id: 'method',
    label: 'Method',
    operators: is,
    options: methods.map((value) => ({ value, label: value })),
  },
  { id: 'status', label: 'Status code', operators: is, inputMode: 'decimal' },
];
const names = fields.map(({ id }) => id);

function StatusCode({ status }: { status: number }) {
  const tone = status < 300 ? 'sage' : status < 400 ? 'neutral' : status < 500 ? 'amber' : 'red';
  return <StatusPill tone={tone}>{status}</StatusPill>;
}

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

export function LogList() {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const search = params.get('q') ?? '';
  const group = classes.find((value) => value === params.get('status_class')) ?? '';
  const range = readRange(params);
  const chosen = readFilters(params, names).filter(
    ({ field, values }) =>
      (field === 'method' && methods.includes(values[0]!)) ||
      (field === 'status' && /^[1-5]\d\d$/.test(values[0]!)),
  );
  const change = (values: Record<string, string>) => writeAddress('', { ...values, page: '' });
  const [typed, type] = useTyped(search, (q) => change({ q }));
  const request = new URLSearchParams({
    ...(search && { q: search }),
    ...(group && { status_class: group }),
    ...Object.fromEntries(chosen.map(({ field, values }) => [field, values[0]!])),
    ...(range && rangeTimes(range, new Date(`${range.end}T23:59:59.999`))),
    limit: String(pageSize),
    page: String(page),
  });
  const query = useApi<{ data: RequestLog[] }>(`logs?${request}`, 10000, true);
  const item = useAddressItem('log');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const filtered = Boolean(search || group || chosen.length || range);
  const clear = () => {
    type('');
    change({ q: '', status_class: '', method: '', status: '', from: '', to: '' });
  };
  return (
    <PageBody>
      <PageHeader
        title="Request logs"
        description="Every request to the API. Credentials and large bodies are removed."
        actions={[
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
        ]}
      />
      {problem && <Banner tone="red">{problem}</Banner>}
      <ServerTable<RequestLog>
        title="Requests"
        heading={false}
        query={query}
        rows={query.data?.data}
        page={page}
        pageSize={pageSize}
        noun="requests"
        lines={2}
        rowId={({ id }) => id}
        rowName={({ method, path }) => `${method} ${path}`}
        onRowOpen={({ id }) => item.show(id)}
        search={
          <TableSearch
            label="Search request ID or path"
            value={typed}
            loading={query.isPlaceholderData}
            onValueChange={type}
          />
        }
        filters={
          <>
            <FilterChips label="Status">
              {['', ...classes].map((value) => (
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
            <Filters
              fields={fields}
              value={chosen}
              onValueChange={(next) => change(latest(next, names))}
            />
            {filtered && (
              <Button size="sm" variant="ghost" onClick={clear}>
                Clear all
              </Button>
            )}
          </>
        }
        filtered={filtered}
        onClear={clear}
        empty={
          <EmptyState picture={<EmptyPicture name="events" />} title="No requests yet">
            Each request your code sends to the API gets a row here within seconds.
          </EmptyState>
        }
        columns={[
          {
            id: 'request',
            header: 'Request',
            cell: ({ method, path, id }) => (
              <TableTitle
                title={
                  <span className={styles.request}>
                    <Badge>{method}</Badge>
                    <code title={path}>{path}</code>
                  </span>
                }
                detail={id}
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
            id: 'latency',
            header: 'Took',
            kind: 'number',
            width: 96,
            cell: ({ latency_ms }) => duration(latency_ms),
          },
          {
            id: 'time',
            header: 'Time',
            width: 168,
            cell: ({ created_at }) => <time dateTime={created_at}>{date(created_at)}</time>,
          },
        ]}
      />
      <Drawer open={item.open} onOpenChange={(open) => !open && item.close()}>
        <DrawerContent>{item.id && <LogFace id={item.id} />}</DrawerContent>
      </Drawer>
    </PageBody>
  );
}

const useLog = (id: string) => useApi<RequestLog>(`logs/${encodeURIComponent(id)}`);
const nameOf = (log?: RequestLog) => (log ? `${log.method} ${log.path}` : 'Request');

function LogFace({ id }: { id: string }) {
  const query = useLog(id);
  return (
    <>
      <DrawerHeader
        title={nameOf(query.data)}
        description="What was asked, and what Flare answered."
      />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
          <LogContent query={query} />
        </SkeletonSwap>
      </DrawerBody>
    </>
  );
}

function Body({ title, value }: { title: string; value: unknown }) {
  return (
    <section className={styles.part}>
      <h3>{title}</h3>
      {value === null || value === undefined ? (
        <p>Nothing was sent.</p>
      ) : (
        <CodeBlock language="json" code={pretty(value)} />
      )}
    </section>
  );
}

function LogContent({ query }: { query: ReturnType<typeof useLog> }) {
  const log = query.data;
  if (!log) return <ReadError query={query} />;
  return (
    <div className={styles.body}>
      <KeyValueList>
        <KeyValue label="Status">
          <StatusCode status={log.status} />
        </KeyValue>
        <KeyValue label="Took" mono>
          {duration(log.latency_ms)}
        </KeyValue>
        <KeyValue label="Time">{date(log.created_at)}</KeyValue>
        {log.key_id ? (
          <KeyValue label="API key ID" mono copy={log.key_id}>
            {log.key_id}
          </KeyValue>
        ) : (
          <KeyValue label="API key">None. Someone signed in, or the route is public.</KeyValue>
        )}
        <KeyValue label="Request ID" mono copy={log.id}>
          {log.id}
        </KeyValue>
      </KeyValueList>
      <Body title="Request body" value={log.request_body} />
      <Body title="Response body" value={log.response_body} />
    </div>
  );
}

export function LogPage({ id }: { id: string }) {
  const query = useLog(id);
  const missing = query.error instanceof ApiError && query.error.status < 500;
  return (
    <PageBody>
      <PageTrail items={[{ label: nameOf(query.data) }]} />
      <PageHeader
        title={nameOf(query.data)}
        description="What was asked, and what Flare answered."
      />
      {!query.data && missing ? (
        <NotFound
          title="This request could not be opened"
          error={query.error}
          back={{ label: 'All requests', href: '/logs' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SectionCard title="Request" role="region" aria-label="Request">
          <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
            <LogContent query={query} />
          </SkeletonSwap>
        </SectionCard>
      )}
    </PageBody>
  );
}

'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { Globe, RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApi } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Card } from '../ds/card';
import { LineChart, counts, formatDay, formatShortDay } from '../ds/chart';
import { TableNumber } from '../ds/data-table';
import { DateRangePicker } from '../ds/date-picker';
import { addDays, localToday } from '../ds/dates';
import { Filters, type FilterField } from '../ds/filters';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { Skeleton } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import board from '../monitoring/board.module.css';
import { BusyCard } from '../monitoring/busy-card';
import details from '../monitoring/details.module.css';
import { ReadError } from '../monitoring/parts';
import { TableCard } from '../monitoring/table-card';
import { writeAddress } from '../sending-list';
import { words } from '../sending-parts';
import { everyDay, metricRange, rangeTimes } from './address';
import { latest, readFilters } from './filters';
import styles from './operations.module.css';

type WorkflowCount = { workflow_id: string; status: string; count: number };
type EngineCount = { type: string; channel: string; count: number };
type Rate = 'bounce' | 'complaint' | 'open' | 'click';
type MetricData = {
  totals: { sent: number; delivered: number };
  rates: Record<Rate, number | null>;
  series: { day: string; sent: number; delivered: number }[];
  workflows: WorkflowCount[];
  engine: EngineCount[];
  alerts: string[];
  basis: string;
};
const refreshEvery = 10000;
const channels = [
  ['email', 'Email'],
  ['in_app', 'In-app'],
  ['sms', 'SMS'],
  ['push', 'Push'],
  ['chat', 'Chat'],
] as const;
const is = [{ value: 'is', label: 'is' }];
const fields: FilterField[] = [
  { id: 'workflow', label: 'Workflow', operators: is },
  { id: 'tag_name', label: 'Tag name', operators: is },
  { id: 'tag_value', label: 'Tag value', operators: is },
];
const names = fields.map(({ id }) => id);
const percent = (value: number | null) =>
  value === null ? '–' : (value * 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
const rates: [Rate, string][] = [
  ['bounce', 'Bounce rate'],
  ['complaint', 'Complaint rate'],
  ['open', 'Open rate'],
  ['click', 'Click rate'],
];

function Totals({ data }: { data?: MetricData }) {
  const tiles = [
    ['Accepted messages', data && counts.full(data.totals.sent)],
    ['Delivered messages', data && counts.full(data.totals.delivered)],
    ...rates.map(([key, label]) => [label, data && percent(data.rates[key] ?? null)]),
  ];
  return (
    <div role="group" className={styles.tiles} aria-label="Totals">
      {tiles.map(([label, value]) => (
        <Card key={label} className={details.tile}>
          <span>{label}</span>
          {value === undefined ? <Skeleton width={72} height={28} /> : <strong>{value}</strong>}
        </Card>
      ))}
    </div>
  );
}

function Delivery({
  query,
  range,
}: {
  query: UseQueryResult<MetricData>;
  range: { from: string; to: string };
}) {
  const days = query.data ? everyDay(query.data.series, range) : [];
  return (
    <Card
      role="region"
      aria-label="Email delivery over time"
      aria-busy={query.isPlaceholderData || undefined}
      className={board.card}
    >
      <LineChart
        area
        name="Email delivery over time"
        summary="Emails by the day they were created, in UTC."
        loading={query.isPending}
        pointName="Day"
        labels={days.map(({ day }) => formatShortDay(day))}
        titles={days.map(({ day }) => formatDay(day))}
        series={[
          {
            key: 'sent',
            name: 'Accepted',
            color: 'ink',
            values: days.map(({ sent }) => sent),
            total: counts.full(query.data?.totals.sent ?? 0),
          },
          {
            key: 'delivered',
            name: 'Delivered',
            color: 'sage',
            values: days.map(({ delivered }) => delivered),
            total: counts.full(query.data?.totals.delivered ?? 0),
          },
        ]}
        height={240}
        empty="No email in these days"
      />
      {query.data && <p className={styles.basis}>{query.data.basis}</p>}
    </Card>
  );
}

export function MetricsPage() {
  const params = useSearchParams();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), refreshEvery);
    return () => clearInterval(timer);
  }, []);
  const domains = useApi<{ id: string; name: string }[]>('domains');
  const range = metricRange(params, now);
  const times = rangeTimes(range, now);
  const domain = params.get('domain_id') ?? '';
  const channel = channels.find(([value]) => value === params.get('channel'))?.[0] ?? '';
  const chosen = readFilters(params, names);
  const request = new URLSearchParams({
    ...times,
    ...(domain && { domain_id: domain }),
    ...(channel && { channel }),
    ...Object.fromEntries(chosen.map(({ field, values }) => [field, values[0]!])),
  });
  const query = useApi<MetricData>(`metrics?${request}`, undefined, true);
  const today = localToday(now);
  const change = (values: Record<string, string>) => writeAddress('', values);
  return (
    <PageBody>
      <PageHeader
        title="Delivery metrics"
        description="Delivery and engagement over the days you choose."
        controls={
          <>
            <Select
              aria-label="Domain"
              tone="surface"
              leading={<Globe size={16} aria-hidden="true" />}
              value={domain || 'all'}
              onValueChange={(value) => change({ domain_id: value === 'all' ? '' : value })}
              className={board.domain}
            >
              <SelectItem value="all">All domains</SelectItem>
              {domains.data?.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </Select>
            <Select
              aria-label="Channel"
              tone="surface"
              value={channel || 'all'}
              onValueChange={(value) => change({ channel: value === 'all' ? '' : value })}
              className={styles.narrow}
            >
              <SelectItem value="all">All channels</SelectItem>
              {channels.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
            <span className={styles.days}>
              <DateRangePicker
                tone="surface"
                label="Days"
                value={range}
                min={addDays(today, -365)}
                max={today}
                onValueChange={({ start, end }) => change({ from: start, to: end, days: '' })}
              />
            </span>
          </>
        }
        actions={[
          {
            label: 'Refresh',
            icon: <RefreshCw size={16} />,
            onSelect: () => setNow(new Date()),
          },
        ]}
      />
      <Filters
        fields={fields}
        value={chosen}
        onValueChange={(next) => change(latest(next, names))}
      />
      <ReadError query={query} />
      {query.data?.alerts.map((alert) => (
        <Banner key={alert} tone="amber">
          {alert}
        </Banner>
      ))}
      {(query.data || query.isPending) && (
        <>
          <Totals data={query.data} />
          <Delivery query={query} range={times} />
          {!chosen.length && (!channel || channel === 'email') && (
            <BusyCard
              first="opened"
              period="The days you chose"
              scope={new URLSearchParams({
                start_date: range.start,
                end_date: range.end,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                ...(domain && { domain_id: domain }),
              }).toString()}
            />
          )}
          <div className={board.board}>
            <div className={board.pair}>
              <TableCard<WorkflowCount>
                title="Workflow triggers"
                note="Accepted by the engine, not yet delivered."
                query={{ ...query, error: null }}
                rows={query.data?.workflows ?? []}
                rowId={({ workflow_id, status }) => `${workflow_id}/${status}`}
                rowName={({ workflow_id }) => workflow_id}
                skeletonRows={4}
                empty={{
                  title: 'No workflow ran in these days',
                  text: 'Trigger a workflow to count it here.',
                }}
                columns={[
                  {
                    id: 'workflow',
                    header: 'Workflow',
                    cell: ({ workflow_id }) => (
                      <TextLink
                        variant="quiet"
                        href={`/workflows/${encodeURIComponent(workflow_id)}`}
                      >
                        {workflow_id}
                      </TextLink>
                    ),
                  },
                  {
                    id: 'status',
                    header: 'Status',
                    kind: 'pill',
                    cell: ({ status }) => <StatusPill>{words(status)}</StatusPill>,
                  },
                  {
                    id: 'count',
                    header: 'Count',
                    kind: 'number',
                    cell: ({ count }) => <TableNumber value={Number(count)} />,
                  },
                ]}
              />
              <TableCard<EngineCount>
                title="Engine events"
                note="Reported by the notification engine."
                query={{ ...query, error: null }}
                rows={query.data?.engine ?? []}
                rowId={({ type, channel: name }) => `${type}/${name}`}
                skeletonRows={4}
                empty={{
                  title: 'No engine events in these days',
                  text: 'They show up once a workflow has run.',
                }}
                columns={[
                  { id: 'type', header: 'Event', cell: ({ type }) => type },
                  {
                    id: 'channel',
                    header: 'Channel',
                    width: 112,
                    cell: ({ channel: name }) =>
                      channels.find(([value]) => value === name)?.[1] ?? name ?? '–',
                  },
                  {
                    id: 'count',
                    header: 'Count',
                    kind: 'number',
                    cell: ({ count }) => <TableNumber value={Number(count)} />,
                  },
                ]}
              />
            </div>
          </div>
        </>
      )}
    </PageBody>
  );
}

'use client';
import { Activity, Globe, Plus, RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApi, type Session } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { TableNumber } from '../ds/data-table';
import { DateRangePicker } from '../ds/date-picker';
import { addDays, localToday } from '../ds/dates';
import { Filters, type FilterField } from '../ds/filters';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { TextLink } from '../ds/text-link';
import board from '../monitoring/board.module.css';
import { BusyCard } from '../monitoring/busy-card';
import { ReadError } from '../monitoring/parts';
import { TableCard } from '../monitoring/table-card';
import { writeAddress } from '../sending-list';
import { words } from '../sending-parts';
import { metricRange, rangeTimes } from './address';
import { latest, readFilters } from './filters';
import { emailsHref, type EmailFilter } from './links';
import { chosenTag } from './metric-groups';
import { Breakdown } from './metrics-breakdown';
import {
  DeliveryOverTime,
  Totals,
  type EngineCount,
  type MetricData,
  type WorkflowCount,
} from './metrics-totals';
import styles from './operations.module.css';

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
  const session = useApi<Session>('session').data;
  const byEmail = !channel || channel === 'email';
  const tag = chosenTag(latest(chosen, names));
  const filter: EmailFilter | null =
    byEmail && tag !== null ? { ...(domain && { domain_id: domain }), ...(tag && { tag }) } : null;
  const scope = new URLSearchParams({
    start_date: range.start,
    end_date: range.end,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...filter,
  }).toString();
  const change = (values: Record<string, string>) => writeAddress('', values);
  return (
    <PageBody>
      <PageHeader
        title="Delivery metrics"
        description="Delivery and engagement over the days you choose."
        primary={
          session && session.principal.role !== 'viewer'
            ? { label: 'New alert', icon: <Plus size={16} />, href: '/alerts?create=rule' }
            : undefined
        }
        actions={[
          {
            label: 'Monitoring',
            icon: <Activity size={16} />,
            href: `/monitoring${domain ? `?domain_id=${domain}` : ''}`,
          },
          {
            label: 'Refresh',
            icon: <RefreshCw size={16} />,
            onSelect: () => setNow(new Date()),
          },
        ]}
      />
      <div className={styles.toolbar} data-tour="metrics-choose">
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
        <Filters
          fields={fields}
          value={chosen}
          onValueChange={(next) => change(latest(next, names))}
        />
      </div>
      <ReadError query={query} />
      {query.data?.alerts.map((alert) => (
        <Banner
          key={alert}
          tone="amber"
          action={
            filter && (
              <TextLink
                arrow
                href={emailsHref(
                  { ...filter, reached: alert.startsWith('Complaint') ? 'complained' : 'bounced' },
                  range,
                )}
              >
                Show these emails
              </TextLink>
            )
          }
        >
          {alert}
        </Banner>
      ))}
      {(query.data || query.isPending) && (
        <>
          <Totals data={query.data} range={range} filter={filter} />
          <DeliveryOverTime query={query} range={times} filter={filter} />
          {filter && (
            <Breakdown
              by={params.get('by')}
              scope={`${scope}&include_sandbox=true`}
              range={range}
              filter={filter}
            />
          )}
          {filter && <BusyCard first="opened" period="The days you chose" scope={scope} />}
          <div className={board.board}>
            <div className={board.pair}>
              <TableCard<WorkflowCount>
                title="Workflow triggers"
                note="What your code asked for, by state."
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
                        variant="inherit"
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
                    cell: ({ workflow_id, count }) => (
                      <TextLink
                        variant="inherit"
                        aria-label={`${count} triggers of ${workflow_id}`}
                        href={hrefOf('workflow-run', { filter: { workflow: workflow_id } })}
                      >
                        <TableNumber value={Number(count)} />
                      </TextLink>
                    ),
                  },
                ]}
              />
              <TableCard<EngineCount>
                title="Notification events"
                note="What happened to them, on every channel."
                query={{ ...query, error: null }}
                rows={query.data?.engine ?? []}
                rowId={({ type, channel: name }) => `${type}/${name}`}
                skeletonRows={4}
                empty={{
                  title: 'No notification event in these days',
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

'use client';
import type { ReactNode } from 'react';
import { Card } from '../ds/card';
import { BarChart, HeatGrid, counts, type Series } from '../ds/chart';
import { vars } from '../ds/chart/parts';
import { EmptyState } from '../ds/empty-state';
import { Skeleton } from '../ds/skeleton';
import { ChangeChip } from '../ds/stat-tile';
import { StatusDot } from '../ds/status-dot';
import { TextLink } from '../ds/text-link';
import { duration } from '../../lib/api';
import { AlertList } from './alert-list';
import type { Alert, Rule } from './alerts';
import styles from './board.module.css';
import {
  busyHours,
  confirmed,
  errorsOf,
  fineOf,
  hours,
  isHour,
  longWeekdays,
  periodLabel,
  periodTitle,
  speedScale,
  tryingOf,
  weekdays,
  type Counted,
  type Latency,
  type Listed,
  type Volume,
} from './data';
import { DeliveryGauge } from './delivery-gauge';
import { Figures, ReadError, ReportCard } from './parts';
import type { UseQueryResult } from '@tanstack/react-query';

export const target = 98;

export function VolumeChart({
  name,
  summary,
  query,
  series,
  empty,
  className,
}: {
  name: string;
  summary: string;
  query: UseQueryResult<Volume>;
  series: (volume: Volume) => Series[];
  empty: ReactNode;
  className?: string;
}) {
  const rows = query.data?.data ?? [];
  const now = new Date();
  if (query.error && !query.data) return <FailedCard name={name} summary={summary} query={query} />;
  return (
    <Card
      role="region"
      aria-label={name}
      aria-busy={query.isPlaceholderData || undefined}
      className={`${styles.card} ${className ?? ''}`}
    >
      <ReadError query={query} />
      {(query.data || query.isPending) && (
        <BarChart
          name={name}
          summary={summary}
          loading={query.isPending}
          pointName={rows[0] && isHour(rows[0].period) ? 'Hour' : 'Day'}
          labels={rows.map(({ period }) => periodLabel(period))}
          titles={rows.map(({ period }) => periodTitle(period, now))}
          series={query.data ? series(query.data) : []}
          height={200}
          empty={empty}
        />
      )}
    </Card>
  );
}

function FailedCard({
  name,
  summary,
  query,
}: {
  name: string;
  summary: string;
  query: UseQueryResult<Volume>;
}) {
  return (
    <ReportCard title={name} description={summary} query={query}>
      {() => null}
    </ReportCard>
  );
}

export const sendsAndErrors = ({ totals, data }: Volume): Series[] => [
  {
    key: 'fine',
    name: 'No errors',
    color: 'sage',
    values: data.map(fineOf),
    total: counts.full(fineOf(totals)),
  },
  {
    key: 'errors',
    name: 'Errors',
    color: 'red',
    values: data.map(errorsOf),
    total: counts.full(errorsOf(totals)),
  },
];

export function RateCard({ query, change }: { query: UseQueryResult<Volume>; change?: number }) {
  return (
    <ReportCard
      title="Delivery rate"
      query={query}
      action={change === undefined ? undefined : <ChangeChip change={change} />}
      skeleton={
        <div className={styles.rateShape}>
          <Skeleton width={246} height={123} className={styles.arch} />
          <Skeleton shape="text" width="100%" />
          <Skeleton shape="text" width="100%" />
          <Skeleton shape="text" width="100%" />
        </div>
      }
    >
      {({ totals }) =>
        totals.sent ? (
          <Rate totals={totals} />
        ) : (
          <EmptyState size="compact" title="Nothing to measure">
            The rate appears after the first email is sent.
          </EmptyState>
        )
      }
    </ReportCard>
  );
}

function Rate({ totals }: { totals: Counted }) {
  return (
    <div className={styles.rate}>
      {confirmed(totals) ? (
        <DeliveryGauge value={(totals.delivered / totals.sent) * 100} target={target} />
      ) : (
        <EmptyState size="compact" title="No delivery confirmed yet">
          The mail server took the emails and has not reported back.
        </EmptyState>
      )}
      <Figures
        rows={[
          { name: 'Delivered', value: counts.full(totals.delivered), tone: 'sage' },
          { name: 'Not confirmed yet', value: counts.full(tryingOf(totals)), tone: 'amber' },
          { name: 'Bounced', value: counts.full(totals.bounced), tone: 'red' },
        ]}
      />
    </div>
  );
}

export function SpeedCard({ query }: { query: UseQueryResult<Latency> }) {
  const totals = query.data?.totals;
  return (
    <ReportCard
      title="Time to deliver"
      description="From your request until the receiving server accepts the email."
      query={query}
      action={
        totals?.recipients ? (
          <dl className={styles.speeds}>
            <div>
              <dt>
                <StatusDot tone="sage" />
                Median
              </dt>
              <dd>{duration(totals.p50_ms ?? 0)}</dd>
            </div>
            <div>
              <dt>
                <StatusDot className={styles.inkDot} />
                Slowest 5%
              </dt>
              <dd>{duration(totals.p95_ms ?? 0)}</dd>
            </div>
          </dl>
        ) : undefined
      }
    >
      {({ data }) =>
        data.length ? (
          <Speeds rows={data} />
        ) : (
          <EmptyState size="compact" title="Nothing was sent in this period">
            Delivery times appear after the first email is accepted.
          </EmptyState>
        )
      }
    </ReportCard>
  );
}

function Speeds({ rows }: { rows: Latency['data'] }) {
  const shown = rows.toSorted((a, b) => b.recipients - a.recipients).slice(0, 5);
  const { ticks, share } = speedScale(shown);
  const at = (value: number) => `${share(value) * 100}%`;
  return (
    <div className={styles.speed}>
      <ol aria-label="Delivery time by mailbox provider">
        {shown.map(({ provider, p50_ms, p95_ms }) => (
          <li key={provider}>
            <span className={styles.provider} title={provider}>
              {provider}
            </span>
            <span
              className={styles.range}
              style={vars({ '--from': at(p50_ms), '--to': at(p95_ms) })}
              aria-hidden="true"
            >
              <i />
            </span>
            <span className={styles.times}>
              <span className="visually-hidden">Median </span>
              {duration(p50_ms)}
              <span className="visually-hidden">, slowest 5% </span>
              <b>{duration(p95_ms)}</b>
            </span>
          </li>
        ))}
      </ol>
      <div className={styles.scale} aria-hidden="true">
        <span>
          {ticks.map((tick) => (
            <i key={tick} style={vars({ '--at': at(tick) })}>
              {duration(tick)}
            </i>
          ))}
        </span>
      </div>
    </div>
  );
}

export function AlertsCard({
  open,
  resolved,
  rules,
}: {
  open: UseQueryResult<Listed<Alert>>;
  resolved: UseQueryResult<Listed<Alert>>;
  rules?: Rule[];
}) {
  const closed = resolved.data?.data.slice(0, 2) ?? [];
  return (
    <ReportCard
      title="Alerts"
      query={open}
      action={
        <TextLink href="/alerts" arrow>
          All rules
        </TextLink>
      }
    >
      {({ data }) => (
        <div className={styles.alerts}>
          {data.length ? (
            <AlertList label="Open alerts" alerts={data.slice(0, 3)} rules={rules} />
          ) : (
            <p className={styles.calm}>
              <StatusDot tone="sage" />
              Nothing is wrong right now.
            </p>
          )}
          {data.length > 3 && (
            <TextLink href="/alerts">
              {data.length - 3} more open {data.length === 4 ? 'alert' : 'alerts'}
            </TextLink>
          )}
          {closed.length > 0 && (
            <section aria-label="Recently resolved" className={styles.resolved}>
              <h4>Resolved</h4>
              <AlertList label="Resolved alerts" alerts={closed} rules={rules} />
            </section>
          )}
        </div>
      )}
    </ReportCard>
  );
}

export function BusyCard({ query }: { query: UseQueryResult<Volume> }) {
  const summary = 'Last 7 days, in your local time.';
  if (query.error && !query.data)
    return <FailedCard name="Busiest hours" summary={summary} query={query} />;
  return (
    <Card role="region" aria-label="Busiest hours" className={styles.card}>
      <ReadError query={query} />
      {(query.data || query.isPending) && (
        <HeatGrid
          size="lg"
          name="Busiest hours"
          summary={summary}
          unit="Sent"
          corner="Day"
          rows={weekdays}
          columns={hours}
          ticks={[0, 3, 6, 9, 12, 15, 18, 21].map((column) => ({ column, text: hours[column]! }))}
          title={(row, column) => `${longWeekdays[row]}, ${hours[column]}:00`}
          values={query.data ? busyHours(query.data.data) : []}
          loading={query.isPending}
          empty="No email in the last 7 days"
        />
      )}
    </Card>
  );
}

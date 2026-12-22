'use client';
import { useState, type ReactNode } from 'react';
import { Card } from '../ds/card';
import { BarChart, LineChart, counts, type Series } from '../ds/chart';
import { vars } from '../ds/chart/parts';
import { EmptyState } from '../ds/empty-state';
import { Segment, Segmented } from '../ds/segmented';
import { Skeleton } from '../ds/skeleton';
import { ChangeChip } from '../ds/stat-tile';
import { StatusDot } from '../ds/status-dot';
import { TextLink } from '../ds/text-link';
import { duration } from '../../lib/api';
import { AlertList } from './alert-list';
import type { Alert, Rule } from './alerts';
import styles from './board.module.css';
import {
  confirmed,
  errorsOf,
  fineOf,
  isHour,
  measured,
  periodLabel,
  periodTitle,
  speedScale,
  tryingOf,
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

export function RateCard({
  query,
  change,
  before,
}: {
  query: UseQueryResult<Volume>;
  change?: number;
  before: string;
}) {
  const compared = change !== undefined && query.data && confirmed(query.data.totals);
  return (
    <ReportCard
      title="Delivery rate"
      description={compared ? `Compared with ${before}.` : undefined}
      query={query}
      action={compared ? <ChangeChip change={change} unit=" points" /> : undefined}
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

const speeds = {
  axis: duration,
  tooltip: duration,
  full: duration,
  whole: false,
};

function SpeedLine({ series }: { series: Latency['series'] }) {
  const now = new Date();
  const points = measured(series);
  const unit = points[0] && isHour(points[0].period) ? 'hour' : 'day';
  if (points.length < 2)
    return (
      <EmptyState size="compact" title={`Not enough ${unit}s to compare`}>
        A line needs email on two {unit}s at least.
      </EmptyState>
    );
  return (
    <LineChart
      name={`Time to deliver per ${unit}`}
      summary={
        points.length < series!.length
          ? `Only the ${points.length} ${unit}s with email are shown.`
          : `One point per ${unit}.`
      }
      pointName={unit === 'hour' ? 'Hour' : 'Day'}
      labels={points.map(({ period }) => periodLabel(period))}
      titles={points.map(({ period }) => periodTitle(period, now))}
      numbers={speeds}
      series={[
        { key: 'p50', name: 'Median', color: 'sage', values: points.map(({ p50_ms }) => p50_ms) },
        {
          key: 'p95',
          name: 'Slowest 5%',
          color: 'ink',
          values: points.map(({ p95_ms }) => p95_ms),
        },
      ]}
      height={180}
    />
  );
}

export function SpeedCard({ query }: { query: UseQueryResult<Latency> }) {
  const [view, setView] = useState('provider');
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
      {({ data, series }) =>
        data.length ? (
          <div className={styles.speedViews}>
            <Segmented label="Show time to deliver" size="sm" value={view} onValueChange={setView}>
              <Segment value="provider">By provider</Segment>
              <Segment value="time">Over time</Segment>
            </Segmented>
            {view === 'time' ? <SpeedLine series={series} /> : <Speeds rows={data} />}
          </div>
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

'use client';
import { useRouter } from 'next/navigation';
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
import type { DayRange } from '../operations/address';
import { emailsHref, type EmailFilter } from '../operations/links';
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
  type Volume,
} from './data';
import { DeliveryGauge } from './delivery-gauge';
import { dayHref } from './links';
import { Figures, ReadError, ReportCard } from './parts';
import type { UseQueryResult } from '@tanstack/react-query';

export const target = 98;

export function VolumeChart({
  tour,
  name,
  summary,
  query,
  series,
  empty,
  filter,
  picker,
  className,
}: {
  tour?: string;
  name: string;
  summary: string;
  query: UseQueryResult<Volume>;
  series: (volume: Volume) => Series[];
  empty: ReactNode;
  filter: EmailFilter;
  picker?: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const rows = query.data?.data ?? [];
  const shown = query.data ? series(query.data) : [];
  const now = new Date();
  if (query.error && !query.data) return <FailedCard name={name} summary={summary} query={query} />;
  return (
    <Card
      role="region"
      aria-label={name}
      aria-busy={query.isPlaceholderData || undefined}
      data-tour={tour}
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
          series={shown}
          height={200}
          empty={empty}
          picker={picker}
          openHint="Click to see these emails"
          onOpen={(column, key) => {
            const period = rows[column]?.period;
            const only = shown.length === 1 ? shown[0]!.key : key;
            if (period) router.push(dayHref(period, only, filter));
          }}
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
  range,
  filter,
}: {
  query: UseQueryResult<Volume>;
  change?: number;
  before: string;
  range: DayRange;
  filter: EmailFilter;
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
          <Rate totals={totals} open={(more) => emailsHref({ ...filter, ...more }, range)} />
        ) : (
          <EmptyState size="compact" title="Nothing to measure">
            The rate appears after the first email is sent.
          </EmptyState>
        )
      }
    </ReportCard>
  );
}

function Rate({ totals, open }: { totals: Counted; open: (more: EmailFilter) => string }) {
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
          {
            name: 'Delivered',
            value: counts.full(totals.delivered),
            tone: 'sage',
            href: open({ reached: 'delivered' }),
          },
          {
            name: 'Not confirmed yet',
            value: counts.full(tryingOf(totals)),
            tone: 'amber',
            href: open({ status: 'sent,delivery_delayed' }),
          },
          {
            name: 'Bounced',
            value: counts.full(totals.bounced),
            tone: 'red',
            href: open({ reached: 'bounced' }),
          },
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

export function SpeedCard({
  query,
  link,
  open,
}: {
  query: UseQueryResult<Latency>;
  link: ReactNode;
  open: (more: EmailFilter) => string;
}) {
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
            <div className={styles.speedTop}>
              <Segmented
                label="Show time to deliver"
                size="sm"
                value={view}
                onValueChange={setView}
              >
                <Segment value="provider">By provider</Segment>
                <Segment value="time">Over time</Segment>
              </Segmented>
              {link}
            </div>
            {view === 'time' ? <SpeedLine series={series} /> : <Speeds rows={data} open={open} />}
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

function Speeds({ rows, open }: { rows: Latency['data']; open: (more: EmailFilter) => string }) {
  const shown = rows.toSorted((a, b) => b.recipients - a.recipients).slice(0, 5);
  const { ticks, share } = speedScale(shown);
  const at = (value: number) => `${share(value) * 100}%`;
  return (
    <div className={styles.speed}>
      <ol aria-label="Delivery time by mailbox provider">
        {shown.map(({ provider, p50_ms, p95_ms }) => (
          <li key={provider}>
            <TextLink
              variant="quiet"
              className={styles.provider}
              title={provider}
              href={open({ provider })}
            >
              {provider}
            </TextLink>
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

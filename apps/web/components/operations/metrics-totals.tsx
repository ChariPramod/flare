'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Card } from '../ds/card';
import { LineChart, counts, formatDay, formatShortDay } from '../ds/chart';
import { Skeleton } from '../ds/skeleton';
import board from '../monitoring/board.module.css';
import details from '../monitoring/details.module.css';
import { everyDay, type DayRange } from './address';
import { emailsHref, type EmailFilter } from './links';
import styles from './operations.module.css';

type Rate = 'bounce' | 'complaint' | 'open' | 'click';
export type WorkflowCount = { workflow_id: string; status: string; count: number };
export type EngineCount = { type: string; channel: string; count: number };
export type MetricData = {
  totals: { sent: number; delivered: number };
  rates: Record<Rate, number | null>;
  series: { day: string; sent: number; delivered: number }[];
  workflows: WorkflowCount[];
  engine: EngineCount[];
  alerts: string[];
};

const percent = (value: number | null) =>
  value === null ? '–' : (value * 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
const rates: [Rate, string, string][] = [
  ['bounce', 'Bounce rate', 'bounced'],
  ['complaint', 'Complaint rate', 'complained'],
  ['open', 'Open rate', 'opened'],
  ['click', 'Click rate', 'clicked'],
];

export function Totals({
  data,
  range,
  filter,
}: {
  data?: MetricData;
  range: DayRange;
  filter: EmailFilter | null;
}) {
  const tiles = [
    ['Sent', data && counts.full(data.totals.sent), 'sent'],
    ['Delivered', data && counts.full(data.totals.delivered), 'delivered'],
    ...rates.map(([key, label, reached]) => [
      label,
      data && percent(data.rates[key] ?? null),
      reached,
    ]),
  ] as [string, string | undefined, string][];
  return (
    <div role="group" className={styles.tiles} aria-label="Totals" data-tour="metrics-totals">
      {tiles.map(([label, value, reached]) => (
        <Card
          key={label}
          className={details.tile}
          href={
            filter && value && !['0', '0%', '–'].includes(value)
              ? emailsHref({ ...filter, reached }, range)
              : undefined
          }
        >
          <span>{label}</span>
          {value === undefined ? <Skeleton width={72} height={28} /> : <strong>{value}</strong>}
        </Card>
      ))}
    </div>
  );
}

export function DeliveryOverTime({
  query,
  range,
  filter,
}: {
  query: UseQueryResult<MetricData>;
  range: { from: string; to: string };
  filter: EmailFilter | null;
}) {
  const router = useRouter();
  const days = query.data ? everyDay(query.data.series, range) : [];
  return (
    <Card
      role="region"
      aria-label="Email delivery over time"
      aria-busy={query.isPlaceholderData || undefined}
      className={board.card}
      data-tour="metrics-days"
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
            name: 'Sent',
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
        openHint="Click to see these emails"
        onOpen={
          filter
            ? (column, key) => {
                const day = days[column]!.day;
                router.push(
                  emailsHref({ ...filter, reached: key ?? 'sent' }, { start: day, end: day }),
                );
              }
            : undefined
        }
      />
      <p className={styles.basis}>
        Bounces and spam complaints are counted per recipient, opens and clicks per email. Opens by
        known machines are left out. Test emails count here.
      </p>
    </Card>
  );
}

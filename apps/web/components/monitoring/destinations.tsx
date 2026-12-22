'use client';
import { useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { duration, useApi } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { formatRate } from '../ds/chart/format';
import { TableNumber, type TableSort } from '../ds/data-table';
import { TextLink } from '../ds/text-link';
import type { EmailFilter } from '../operations/links';
import { plural } from '../side-panel/sections/numbers';
import {
  confirmed,
  daysPerMark,
  destinationHealth,
  destinations,
  foldRest,
  ordered,
  strips,
  stripText,
  type Destination,
  type DestinationOrder,
  type Latency,
  type Listed,
  type Mark,
  type ProviderRow,
  type ProviderVolume,
} from './data';
import styles from './destinations.module.css';
import { TableCard } from './table-card';

function Strip({ marks, noun }: { marks?: Mark[]; noun: string }) {
  if (!marks) return <TableNumber value={null} />;
  return (
    <span className={styles.strip} role="img" aria-label={stripText(marks, noun)}>
      {marks.map((mark, index) => (
        <i key={index} data-mark={mark} />
      ))}
    </span>
  );
}

const first = 6;
const most = 40;
export function Destinations({
  scope,
  hourly,
  periods,
  periodName,
  latency,
  slowFrom,
  open,
}: {
  scope: string;
  hourly: boolean;
  periods: string[];
  periodName: string;
  latency: UseQueryResult<Latency>;
  slowFrom: number;
  open: (more: EmailFilter) => string;
}) {
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState<TableSort>({ column: 'sent', direction: 'descending' });
  const query = useApi<Listed<ProviderRow>>(
    `platform/metrics/breakdown?by=provider&${scope}`,
    60000,
    true,
  );
  const rows = ordered(
    destinations(query.data?.data ?? [], latency.data?.data ?? []),
    sort.column as DestinationOrder,
    sort.direction === 'ascending',
  );
  const shown = all ? rows : foldRest(rows, first);
  const names = shown.filter(({ others }) => !others).map(({ name }) => name);
  const detail = useApi<ProviderVolume>(
    `platform/metrics/timeseries?by=provider&${scope}&provider=${encodeURIComponent(
      names.slice(0, most).join(',') || 'none',
    )}`,
    60000,
    true,
  );
  const marks = strips(detail.data?.data ?? [], periods);
  const step = daysPerMark(periods.length);
  const quiet = Array.from({ length: Math.ceil(periods.length / step) }, (): Mark => 'none');
  const noun = hourly ? 'hours' : step > 1 ? `spans of ${step} days` : 'days';
  const time = (value: number | null) =>
    value === null ? <TableNumber value={null} /> : duration(value);
  return (
    <TableCard<Destination>
      tour="monitoring-providers"
      title="Where your email goes"
      note={rows.length ? plural(rows.length, 'mailbox provider') : undefined}
      action={
        <TextLink href="#bounce-reasons" arrow>
          Bounce reasons
        </TextLink>
      }
      query={query}
      rows={shown}
      rowId={({ name }) => name}
      noun="mailbox providers"
      skeletonRows={first}
      sort={sort}
      onSortChange={setSort}
      empty={{
        title: 'Nothing was sent in this period',
        text: 'Each mailbox provider you send to gets a row here.',
      }}
      footer={
        rows.length > first + 1 ? (
          <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length}`}
          </Button>
        ) : undefined
      }
      columns={[
        {
          id: 'name',
          header: 'Mailbox provider',
          cell: ({ name, others }) =>
            others ? (
              name
            ) : (
              <TextLink variant="inherit" title={name} href={open({ provider: name })}>
                {name}
              </TextLink>
            ),
        },
        {
          id: 'status',
          header: 'Status',
          kind: 'pill',
          width: 124,
          cell: (row) => {
            const { tone, text } = destinationHealth(row, slowFrom);
            return <StatusPill tone={tone}>{text}</StatusPill>;
          },
        },
        {
          id: 'strip',
          header: periodName,
          width: 196,
          cell: ({ name, others }) => (
            <Strip
              marks={others || !detail.data ? undefined : (marks.get(name) ?? quiet)}
              noun={noun}
            />
          ),
        },
        {
          id: 'sent',
          header: 'Sent',
          kind: 'number',
          width: 96,
          sortable: true,
          cell: ({ sent }) => <TableNumber value={sent} />,
        },
        {
          id: 'delivered',
          header: 'Delivered',
          kind: 'number',
          width: 108,
          sortable: true,
          cell: (row) => (
            <span data-tone={destinationHealth(row, slowFrom).tone} className={styles.rate}>
              {confirmed(row) ? formatRate((row.delivered / row.sent) * 100) : '–'}
            </span>
          ),
        },
        {
          id: 'median',
          header: 'Median',
          kind: 'number',
          width: 96,
          sortable: true,
          cell: ({ median }) => time(median),
        },
        {
          id: 'slowest',
          header: 'Slowest 5%',
          kind: 'number',
          width: 128,
          sortable: true,
          cell: ({ slowest }) => time(slowest),
        },
      ]}
    />
  );
}

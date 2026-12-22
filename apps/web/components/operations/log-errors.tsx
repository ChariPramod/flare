'use client';
import { useSearchParams } from 'next/navigation';
import { date, useApi } from '../../lib/api';
import { Badge } from '../ds/badge';
import { Button } from '../ds/button';
import { TableNumber, TableTitle } from '../ds/data-table';
import { DateRangePicker } from '../ds/date-picker';
import { localToday } from '../ds/dates';
import { TextLink } from '../ds/text-link';
import { TableCard } from '../monitoring/table-card';
import { words } from '../sending-parts';
import { hrefOf } from '../../lib/connections';
import { readLogQuery } from './log-query';
import { changeLogs, LogFilters, SourceSelect, StatusCode } from './log-parts';
import styles from './operations.module.css';

type ErrorGroup = {
  method: string;
  endpoint: string;
  response_status: number;
  name: string;
  count: number;
  first_at: string;
  last_at: string;
  example: { log_id: string; message: string | null };
};
const most = 100;

export function LogErrors({ onOpen }: { onOpen: (id: string) => void }) {
  const params = useSearchParams();
  const { range, shared, source, byKey, chosen } = readLogQuery(params);
  const search = new URLSearchParams({ limit: String(most), ...shared });
  const query = useApi<{ data: ErrorGroup[]; has_more: boolean }>(
    `platform/logs/errors?${search}`,
    30000,
    true,
  );
  const rows = query.data?.data ?? [];
  const kept = {
    source,
    ...Object.fromEntries(
      ['api_key_id', 'from', 'to'].map((name) => [name, params.get(name) ?? '']),
    ),
  };
  return (
    <TableCard<ErrorGroup>
      title="Errors"
      note={`Failed requests by route and error, ${range ? 'in the days you chose' : 'in the last 7 days'}.`}
      action={
        <span className={styles.toolbar}>
          <SourceSelect source={source} disabled={byKey} />
          <LogFilters chosen={chosen} only={['api_key_id', 'path']} />
          <span className={styles.days}>
            <DateRangePicker
              size="sm"
              tone="surface"
              label="Errors between"
              placeholder="Last 7 days"
              value={range}
              max={localToday()}
              onValueChange={({ start, end }) => changeLogs({ from: start, to: end })}
            />
          </span>
          {range && (
            <Button size="sm" variant="ghost" onClick={() => changeLogs({ from: '', to: '' })}>
              Last 7 days
            </Button>
          )}
        </span>
      }
      query={query}
      rows={rows}
      rowId={({ example }) => example.log_id}
      rowName={({ method, endpoint, response_status }) =>
        `${method} ${endpoint}, ${response_status}`
      }
      onRowOpen={({ example }) => onOpen(example.log_id)}
      noun="errors"
      lines={2}
      empty={{
        title: 'No failed requests',
        text:
          source === 'key'
            ? 'Every request of your code in this time was answered without an error.'
            : 'Every request in this time was answered without an error.',
      }}
      columns={[
        {
          id: 'error',
          header: 'Latest reason',
          cell: ({ method, endpoint, response_status, name, example }) => {
            const reason =
              example.message?.replaceAll('`', '') ??
              (name.startsWith('http_')
                ? `Answered ${response_status} without a reason`
                : words(name));
            return (
              <TableTitle
                title={<span title={reason}>{reason}</span>}
                detail={
                  <span className={styles.request}>
                    <Badge>{method}</Badge>
                    <code title={`${endpoint} · ${name}`}>
                      {endpoint} · {name}
                    </code>
                  </span>
                }
              />
            );
          },
        },
        {
          id: 'status',
          header: 'Status',
          kind: 'pill',
          width: 104,
          cell: ({ response_status }) => <StatusCode status={response_status} />,
        },
        {
          id: 'count',
          header: 'Times',
          kind: 'number',
          width: 88,
          cell: ({ method, endpoint, response_status, count }) => (
            <TextLink
              variant="quiet"
              aria-label={`Show the ${count} requests`}
              href={hrefOf('log', {
                filter: {
                  ...kept,
                  path: endpoint,
                  method,
                  status: String(response_status),
                },
              })}
            >
              <TableNumber value={count} />
            </TextLink>
          ),
        },
        {
          id: 'first',
          header: 'First seen',
          width: 136,
          cell: ({ first_at }) => <time dateTime={first_at}>{date(first_at)}</time>,
        },
        {
          id: 'last',
          header: 'Last seen',
          width: 136,
          cell: ({ last_at }) => <time dateTime={last_at}>{date(last_at)}</time>,
        },
      ]}
      footer={
        query.data?.has_more && (
          <p className={styles.basis}>Showing the {most} most frequent errors.</p>
        )
      }
    />
  );
}

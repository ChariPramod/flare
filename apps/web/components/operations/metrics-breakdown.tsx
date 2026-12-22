'use client';
import { Download } from 'lucide-react';
import { saveFile } from '../../lib/download';
import { useApi } from '../../lib/api';
import { Button } from '../ds/button';
import { formatRate } from '../ds/chart/format';
import { TableNumber } from '../ds/data-table';
import { Select, SelectItem } from '../ds/select';
import { TextLink } from '../ds/text-link';
import type { Listed } from '../monitoring/data';
import { TableCard } from '../monitoring/table-card';
import { writeAddress } from '../sending-list';
import type { DayRange } from './address';
import { csvOf } from './csv';
import { emailsHref, type EmailFilter } from './links';
import { groups, type GroupRow } from './metric-groups';
import styles from './operations.module.css';

const share = (part: number, whole: number) =>
  whole ? formatRate((part / whole) * 100) : <TableNumber value={null} />;

export function Breakdown({
  by,
  scope,
  range,
  filter,
}: {
  by: string | null;
  scope: string;
  range: DayRange;
  filter: EmailFilter;
}) {
  const group = groups.find(({ value }) => value === by) ?? groups[0]!;
  const query = useApi<Listed<GroupRow>>(
    `platform/metrics/breakdown?by=${group.value}&${scope}`,
    60000,
    true,
  );
  const rows = (query.data?.data ?? [])
    .filter((row) => row.tag_name !== 'broadcast')
    .toSorted((a, b) => b.sent - a.sent);
  const nameOf = (row: GroupRow) => group.name(row) ?? group.none;
  const open = (row: GroupRow, reached: string) => {
    const own = group.filter(row);
    return own ? emailsHref({ ...filter, ...own, reached }, range) : undefined;
  };
  const number = (row: GroupRow, value: number, reached: string, what: string) => {
    const href = value ? open(row, reached) : undefined;
    return href ? (
      <TextLink variant="inherit" href={href} aria-label={`${value} ${what}, ${nameOf(row)}`}>
        <TableNumber value={value} />
      </TextLink>
    ) : (
      <TableNumber value={value} />
    );
  };
  const save = () =>
    saveFile(
      `flare-by-${group.value}-${range.start}-${range.end}.csv`,
      new Blob(
        [
          csvOf(
            [group.label, 'Sent', 'Delivered', 'Bounced', 'Marked as spam', 'Opened', 'Clicked'],
            rows.map((row) => [
              nameOf(row),
              row.sent,
              row.delivered,
              row.bounced,
              row.complained,
              row.unique_opened,
              row.unique_clicked,
            ]),
          ),
        ],
        { type: 'text/csv' },
      ),
    );
  return (
    <TableCard<GroupRow>
      id="compare"
      tour="metrics-compare"
      title="Compare"
      note="Recipients. Choose a number to see its emails."
      action={
        <span className={styles.toolbar}>
          <Select
            size="sm"
            tone="surface"
            aria-label="Compare by"
            className={styles.compare}
            value={group.value}
            onValueChange={(value) => writeAddress('', { by: value })}
          >
            {groups.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                By {label.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}
              </SelectItem>
            ))}
          </Select>
          <Button
            size="sm"
            variant="outline"
            leading={<Download size={16} aria-hidden="true" />}
            disabled={!rows.length}
            onClick={save}
          >
            Save as CSV
          </Button>
        </span>
      }
      query={query}
      rows={rows}
      rowId={(row) => JSON.stringify(group.filter(row))}
      rowName={nameOf}
      noun={group.many}
      skeletonRows={4}
      empty={{
        title: 'No email in these days',
        text: `Each of your ${group.many} that sent something gets a row here.`,
      }}
      columns={[
        {
          id: 'name',
          header: group.label,
          cell: (row) => <span title={nameOf(row)}>{nameOf(row)}</span>,
        },
        {
          id: 'sent',
          header: 'Sent',
          kind: 'number',
          width: 104,
          cell: (row) => number(row, row.sent, 'sent', 'sent'),
        },
        {
          id: 'delivered',
          header: 'Delivered',
          kind: 'number',
          width: 112,
          cell: (row) => share(row.delivered, row.sent),
        },
        {
          id: 'bounced',
          header: 'Bounced',
          kind: 'number',
          width: 104,
          cell: (row) => number(row, row.bounced, 'bounced', 'bounced'),
        },
        {
          id: 'complained',
          header: 'Spam',
          kind: 'number',
          width: 88,
          cell: (row) => number(row, row.complained, 'complained', 'marked as spam'),
        },
        {
          id: 'opened',
          header: 'Opened',
          kind: 'number',
          width: 104,
          cell: (row) => share(row.unique_opened, row.delivered),
        },
        {
          id: 'clicked',
          header: 'Clicked',
          kind: 'number',
          width: 104,
          cell: (row) => share(row.unique_clicked, row.delivered),
        },
      ]}
    />
  );
}

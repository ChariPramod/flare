'use client';

import { date } from '../lib/api';
import {
  sourceLabel,
  sourceText,
  statusLabels,
  type ContactLine,
  type ContactStatus,
} from '../lib/contacts';
import { day } from './audience-parts';
import styles from './contacts.module.css';
import { showCustomValue, type CustomFieldRow } from './custom-fields';
import { StatusPill } from './ds/badge';
import { TableNumber, type TableColumn } from './ds/data-table';

const pillTones = { subscribed: 'sage', unsubscribed: 'neutral', blocked: 'red' } as const;

export function ContactBadge({ status, className }: { status: ContactStatus; className?: string }) {
  return (
    <StatusPill tone={pillTones[status]} className={className}>
      {statusLabels[status]}
    </StatusPill>
  );
}

function ListsCell({ segments }: { segments: ContactLine['segments'] }) {
  if (!segments.length)
    return (
      <span className={styles.none}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">No list</span>
      </span>
    );
  const names = segments.map(({ name }) => name).join(', ');
  return (
    <span className={styles.lists} title={names}>
      <span aria-hidden="true">{segments[0]!.name}</span>
      {segments.length > 1 && <b aria-hidden="true">+{segments.length - 1}</b>}
      <span className="visually-hidden">{names}</span>
    </span>
  );
}

function DayCell({ value, none }: { value: string | null; none: string }) {
  if (!value)
    return (
      <span className={styles.none}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{none}</span>
      </span>
    );
  return (
    <time dateTime={value} title={date(value)} className={styles.day}>
      {day(value)}
    </time>
  );
}

export const optionalColumns = (
  fields: CustomFieldRow[],
): (TableColumn<ContactLine> & { usual: boolean })[] => [
  {
    id: 'opens',
    header: 'Opens',
    kind: 'number',
    width: 92,
    usual: true,
    sortable: true,
    cell: ({ opens }) => <TableNumber value={opens} />,
  },
  {
    id: 'clicks',
    header: 'Clicks',
    kind: 'number',
    width: 92,
    usual: true,
    sortable: true,
    cell: ({ clicks }) => <TableNumber value={clicks} />,
  },
  {
    id: 'last_activity_at',
    header: 'Last active',
    width: 124,
    usual: true,
    sortable: true,
    firstSort: 'descending',
    cell: ({ last_activity_at }) => (
      <DayCell value={last_activity_at} none="No open or click yet" />
    ),
  },
  {
    id: 'segments',
    header: 'Lists',
    width: 128,
    usual: false,
    sortable: true,
    firstSort: 'descending',
    cell: ListsCell,
  },
  {
    id: 'consent_source',
    header: 'Joined through',
    width: 136,
    usual: false,
    sortable: true,
    cell: ({ consent_source }) => (
      <span title={sourceText(consent_source)} className={consent_source ? undefined : styles.none}>
        {sourceLabel(consent_source)}
      </span>
    ),
  },
  ...fields.map(({ name, type }) => ({
    id: `properties.${name}`,
    header: name.charAt(0).toUpperCase() + name.slice(1),
    width: 96,
    usual: false,
    kind: type === 'number' ? ('number' as const) : ('text' as const),
    cell: ({ properties }: ContactLine) => showCustomValue(properties[name]?.value),
  })),
  {
    id: 'created_at',
    header: 'Added',
    width: 88,
    usual: false,
    sortable: true,
    firstSort: 'descending',
    cell: ({ created_at }) => <DayCell value={created_at} none="Unknown" />,
  },
];

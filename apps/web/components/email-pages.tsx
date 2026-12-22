'use client';
import { Send } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, isMissing, useApi } from '../lib/api';
import { Compose } from './compose-email';
import { Button } from './ds/button';
import { TableTitle, type TableColumn } from './ds/data-table';
import { DateRangePicker } from './ds/date-picker';
import { localToday } from './ds/dates';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { EmailDetail } from './email-detail';
import { rangeTimes, readRange } from './operations/address';
import { SendingAccess } from './sending-access';
import { CursorList, cursorSize, useTyped, writeAddress, type CursorPage } from './sending-list';
import { deliveryName, DeliveryPill, EngineMissing, ReadOnly, When, words } from './sending-parts';
import styles from './sending.module.css';

export { Domains } from './domain-pages';
export { Suppressions } from './suppressions-page';

type EmailRow = {
  id: string;
  from: string;
  to: string[];
  subject: string | null;
  status: string;
  last_event: string;
  hold_reason?: string | null;
  scheduled_at: string | null;
  created_at: string;
};
const statuses = [
  'scheduled',
  'queued',
  'held',
  'sent',
  'delivered',
  'opened',
  'clicked',
  'delivery_delayed',
  'bounced',
  'complained',
  'suppressed',
  'failed',
  'canceled',
];
const anyStatus = 'any';
const shownStatus = ({ status, last_event }: EmailRow) => (status === 'held' ? status : last_event);
const people = (to: string[]) =>
  to.length > 2 ? `${to.slice(0, 2).join(', ')} and ${to.length - 2} more` : to.join(', ');

const columns: TableColumn<EmailRow>[] = [
  {
    id: 'subject',
    header: 'Subject',
    cell: (email) => (
      <TableTitle title={email.subject || '(No subject)'} detail={`To ${people(email.to)}`} />
    ),
  },
  {
    id: 'from',
    header: 'From',
    width: 240,
    cell: (email) => <span title={email.from}>{email.from}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    width: 210,
    cell: (email) => (
      <span className={styles.statusCell}>
        <DeliveryPill status={shownStatus(email)} />
        {email.status === 'scheduled' && <small>Sends {date(email.scheduled_at)}</small>}
        {email.hold_reason && <small>{words(email.hold_reason)}</small>}
      </span>
    ),
  },
  {
    id: 'created_at',
    header: 'Created',
    width: 160,
    cell: (email) => <When at={email.created_at} />,
  },
];

export function Emails({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <EmailDetail key={id} id={id} writable={writable} />
  ) : (
    <EmailList writable={writable} />
  );
}

function EmailList({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const [composing, setComposing] = useState(false);
  const search = params.get('q') ?? '';
  const status = statuses.find((value) => value === params.get('status')) ?? '';
  const after = params.get('after') ?? '';
  const range = readRange(params);
  const change = (values: Record<string, string>) => writeAddress('', { ...values, after: '' });
  const [typed, type] = useTyped(search, (q) => change({ q }));
  const times = range && rangeTimes(range, new Date(`${range.end}T23:59:59.999`));
  const request = new URLSearchParams({
    limit: String(cursorSize),
    ...(search && { q: search }),
    ...(status && { status }),
    ...(times && { created_after: times.from, created_before: times.to }),
    ...(after && { after }),
  });
  const query = useApi<CursorPage<EmailRow>>(`platform/emails?${request}`, 5000, true);
  const filtered = Boolean(search || status || range);
  const clear = () => {
    type('');
    change({ q: '', status: '', from: '', to: '' });
  };
  return (
    <PageBody>
      <PageHeader
        title="Emails"
        description="Every email this environment sent, with where it is now."
        primary={
          writable
            ? {
                label: 'Send email',
                icon: <Send size={16} aria-hidden="true" />,
                onSelect: () => setComposing(true),
              }
            : undefined
        }
      />
      {!writable && (
        <ReadOnly>
          You can read every email here. Sending needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <SendingAccess />
      {isMissing(query.error) ? (
        <EngineMissing />
      ) : (
        <CursorList
          label="Emails"
          noun="emails"
          query={query}
          place={request.toString()}
          after={after}
          onTurn={(next) => writeAddress('', { after: next }, 'push')}
          filtered={filtered}
          columns={columns}
          rowName={(email) => email.subject || '(No subject)'}
          rowHref={(email) => `/emails/${email.id}`}
          toolbar={
            <TableToolbar
              search={
                <TableSearch
                  label="Search emails…"
                  value={typed}
                  loading={query.isPlaceholderData}
                  onValueChange={type}
                />
              }
            >
              <Select
                size="sm"
                tone="surface"
                aria-label="Status"
                className={styles.status}
                value={status || anyStatus}
                onValueChange={(next) => change({ status: next === anyStatus ? '' : next })}
              >
                <SelectItem value={anyStatus}>Any status</SelectItem>
                {statuses.map((value) => (
                  <SelectItem key={value} value={value}>
                    {deliveryName(value)}
                  </SelectItem>
                ))}
              </Select>
              <span className={styles.dates}>
                <DateRangePicker
                  size="sm"
                  tone="surface"
                  label="Created between"
                  placeholder="Any date"
                  value={range}
                  max={localToday()}
                  onValueChange={({ start, end }) => change({ from: start, to: end })}
                />
              </span>
              {filtered && (
                <Button size="sm" variant="ghost" onClick={clear}>
                  Clear all
                </Button>
              )}
            </TableToolbar>
          }
          nothingFound={
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title="No matching emails"
              action={
                <Button size="sm" variant="outline" onClick={clear}>
                  Clear search and show all
                </Button>
              }
            >
              The search covers the subject, the sender, every recipient and the email ID.
            </EmptyState>
          }
          empty={
            <EmptyState
              picture={<EmptyPicture name="campaigns" />}
              title="No emails yet"
              action={
                writable && (
                  <Button size="sm" variant="primary" onClick={() => setComposing(true)}>
                    Send your first email
                  </Button>
                )
              }
            >
              Emails you send from the API, SMTP or this page appear here within seconds.
            </EmptyState>
          }
        />
      )}
      <Compose open={composing} onOpenChange={setComposing} />
    </PageBody>
  );
}

'use client';
import { Ban, Send } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, date, isMissing, useApi } from '../lib/api';
import { countEmails } from '../lib/email-bulk';
import { holdReason } from '../lib/hold-reasons';
import { Compose } from './compose-email';
import { BulkAction } from './ds/bulk-bar';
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

import { useEmailBulk } from './email-bulk';
import { EmailDetail } from './email-detail';
import { ExportMenu } from './export-menu';
import { rangeTimes, readRange } from './operations/address';
import { SendingAccess } from './sending-access';
import {
  CursorList,
  cursorSize,
  useSelection,
  useTyped,
  writeAddress,
  type CursorPage,
} from './sending-list';
import {
  deliveryName,
  DeliveryPill,
  EngineMissing,
  ReadOnly,
  waitingToLeave,
  When,
} from './sending-parts';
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
        {email.hold_reason && <small>{holdReason(email.hold_reason).short}</small>}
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
  const filter: Record<string, string> = {
    ...(search && { q: search }),
    ...(status && { status }),
    ...(times && { created_after: times.from, created_before: times.to }),
  };
  const request = new URLSearchParams({
    limit: String(cursorSize),
    ...filter,
    ...(after && { after }),
  });
  const query = useApi<CursorPage<EmailRow>>(`platform/emails?${request}`, 5000, true);
  const filtered = Boolean(search || status || range);
  const clear = () => {
    type('');
    change({ q: '', status: '', from: '', to: '' });
  };
  const [selection, select, unselect] = useSelection(request.toString());
  const rows = query.data?.data ?? [];
  const more = Boolean(query.data?.has_more || after);
  const pageKind = waitingToLeave.includes(status) ? 'cancel' : 'resend';
  const matching = useQuery({
    queryKey: ['api', 'platform/emails', pageKind, filter],
    queryFn: () => countEmails(pageKind, filter, api),
    enabled:
      Boolean(status) && more && rows.length > 0 && rows.every(({ id }) => selection.ids.has(id)),
  });
  const bulk = useEmailBulk(unselect);
  const chosen = rows.filter(({ id }) => selection.ids.has(id));
  const idsOf = (waiting: boolean) =>
    chosen.filter((email) => waitingToLeave.includes(email.status) === waiting).map(({ id }) => id);
  const cancelable = idsOf(true);
  const repeatable = idsOf(false);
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
          total={matching.data}
          selection={writable ? selection : undefined}
          onSelectionChange={select}
          bulkActions={
            <>
              {cancelable.length > 0 && (
                <BulkAction
                  icon={<Ban size={16} aria-hidden="true" />}
                  loading={bulk.counting === 'cancel'}
                  onClick={() =>
                    void bulk.start({
                      kind: 'cancel',
                      ids: cancelable,
                      filter: selection.all ? filter : undefined,
                    })
                  }
                >
                  {repeatable.length ? 'Cancel those waiting' : 'Cancel'}
                </BulkAction>
              )}
              {repeatable.length > 0 && (
                <BulkAction
                  icon={<Send size={16} aria-hidden="true" />}
                  loading={bulk.counting === 'resend'}
                  onClick={() =>
                    void bulk.start({
                      kind: 'resend',
                      ids: repeatable,
                      filter: selection.all ? filter : undefined,
                    })
                  }
                >
                  {cancelable.length ? 'Send the others again' : 'Send again'}
                </BulkAction>
              )}
            </>
          }
          toolbar={
            <TableToolbar
              action={
                <ExportMenu
                  path="platform/emails/export"
                  params={filter}
                  file="emails"
                  what={filtered ? 'Matching emails' : 'Every email'}
                />
              }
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
      {bulk.dialog}
    </PageBody>
  );
}

'use client';

import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Eye } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError, duration, isMissing, useApi } from '../lib/api';
import { outcomes, type Statistics } from '../lib/campaign-report';
import { personEvents, type EmailMoment } from './campaign-report-data';
import styles from './campaign-recipients.module.css';
import { Avatar } from './ds/avatar';
import { StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button, IconButton } from './ds/button';
import { Card, Tray, TrayCards } from './ds/card';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from './ds/drawer';
import { EmptyState } from './ds/empty-state';
import { EventTimeline, TimelineEvent } from './ds/event-timeline';
import { AppliedFilter, FilterChip, FilterChips } from './ds/filter-chip';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { Skeleton, SkeletonSwap, SkeletonText } from './ds/skeleton';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { byDay } from './side-panel/sections/activity';
import { useTyped, writeAddress } from './sending-list';
import { useQuiet } from './side-panel/sections/data';

export type Recipient = {
  id: string;
  contact_id?: string | null;
  email: string;
  outcome: string;
  reason: string | null;
  variant: string | null;
  count?: number;
};
type Recipients = { data: Recipient[]; has_more: boolean };
type PersonEmail = { id: string; broadcast_id: string | null; subject: string };

const tones: Record<string, Tone> = {
  opened: 'sage',
  clicked: 'sage',
  bounced: 'red',
  complained: 'red',
  failed: 'red',
  unsubscribed: 'amber',
  pending: 'amber',
};
const outcomeOf = (value: string) => ({
  label: outcomes[value]?.label ?? value,
  tone: tones[value] ?? ('neutral' as const),
});
const pageSize = 25;

const filters: [string, string, (counts: Statistics) => number][] = [
  ['', 'All', (counts) => counts.recipients],
  ['delivered', 'Delivered', (counts) => counts.delivered],
  ['opened', 'Opened', (counts) => counts.opened],
  ['not_opened', 'Did not open', (counts) => counts.delivered - counts.opened],
  ['clicked', 'Clicked', (counts) => counts.clicked],
  ['bounced', 'Bounced', (counts) => counts.bounced],
  ['unsubscribed', 'Unsubscribed', (counts) => counts.unsubscribed],
  ['complained', 'Marked as spam', (counts) => counts.complained],
  ['unsent', 'Not sent', (counts) => counts.skipped + counts.failed + counts.canceled],
];

export const peopleHref = (
  id: string,
  type: string,
  only: { link?: string; reason?: string } = {},
) => `/broadcasts/${id}?${new URLSearchParams({ people: type || 'all', ...only })}#recipients`;

async function downloadRecipients(id: string, filter: URLSearchParams) {
  const response = await fetch(
    `/api/platform/broadcasts/${id}/recipients?${new URLSearchParams([...filter, ['format', 'csv']])}`,
  );
  if (!response.ok) {
    const { message } = (await response.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(message ?? 'The export failed. Try again.', response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'recipients.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const nameOf = (email: string) => email.split('@')[0]!.replaceAll(/[._+-]+/g, ' ');

function columnsFor(type: string, versions: boolean) {
  const columns: TableColumn<Recipient>[] = [
    {
      id: 'email',
      header: 'Email',
      cell: (row) => (
        <TableTitle
          title={row.email}
          leading={<Avatar name={nameOf(row.email)} size="sm" decorative />}
        />
      ),
    },
  ];
  columns.push({
    id: 'outcome',
    header: 'Status',
    kind: 'pill',
    width: 144,
    cell: (row) => {
      const { label, tone } = outcomeOf(row.outcome);
      return <StatusPill tone={tone}>{label}</StatusPill>;
    },
  });
  if (versions)
    columns.push({
      id: 'variant',
      header: 'Version',
      width: 100,
      cell: (row) => row.variant ?? '—',
    });
  if (type === 'bounced' || type === 'unsent')
    columns.push({
      id: 'reason',
      header: 'Reason',
      width: 280,
      cell: (row) => <span title={row.reason ?? undefined}>{row.reason ?? '—'}</span>,
    });
  if (type === 'opened' || type === 'clicked')
    columns.push({
      id: 'count',
      header: type === 'opened' ? 'Opens' : 'Clicks',
      kind: 'number',
      cell: (row) => <TableNumber value={row.count ?? 0} />,
    });
  return columns;
}

export function RecipientTable({
  campaign,
  counts,
  live,
  versions,
}: {
  campaign: { id: string; name?: string; sender?: string };
  counts: Statistics;
  live: number;
  versions: boolean;
}) {
  const { id } = campaign;
  const address = useSearchParams();
  const asked = address.get('people') ?? '';
  const type = filters.some(([value]) => value === asked) ? asked : '';
  const email = (address.get('q') ?? '').slice(0, 254);
  const link = address.get('link') ?? '';
  const reason = address.get('reason') ?? '';
  const change = (values: Record<string, string>) => writeAddress('', values);
  const [text, search] = useTyped(email, (q) => change({ q }));
  const place = [type, email, link, reason].join('?');
  const [pages, setPages] = useState({ place, cursors: [] as string[] });
  const cursors = pages.place === place ? pages.cursors : [];
  const setCursors = (next: string[]) => setPages({ place, cursors: next });
  const [open, setOpen] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const filter = new URLSearchParams();
  if (type) filter.set('type', type);
  if (email) filter.set('email', email);
  if (link) filter.set('link', link);
  if (reason) filter.set('reason', reason);
  const params = new URLSearchParams([...filter, ['limit', String(pageSize)]]);
  if (cursors.length) params.set('after', cursors.at(-1)!);
  const query = useApi<Recipients>(`platform/broadcasts/${id}/recipients?${params}`, live, true);
  const rows = query.data?.data ?? [];
  const chosen = filters.find(([value]) => value === type)!;
  const known = email || link || reason ? undefined : chosen[2](counts);
  const first = cursors.length * pageSize + 1;
  const last = first + rows.length - 1;
  const total = known === undefined || known < last ? undefined : known;
  const index = rows.findIndex((row) => row.id === open);
  const person = rows[index];
  const clear = () => {
    search('');
    change({ people: '', q: '', link: '', reason: '' });
  };
  const exportRows = () => {
    setExporting(true);
    setExportError('');
    const shown = new URLSearchParams(filter);
    if (text.trim()) shown.set('email', text.trim());
    else shown.delete('email');
    void downloadRecipients(id, shown)
      .catch((error: Error) => setExportError(error.message))
      .finally(() => setExporting(false));
  };
  const paged = cursors.length > 0 || query.data?.has_more;
  return (
    <section
      id="recipients"
      aria-label="Recipients"
      data-tour="broadcasts-people"
      className={styles.recipients}
    >
      <h2 className="visually-hidden">Recipients</h2>
      {exportError && <Banner tone="red">{exportError}</Banner>}
      {query.error && (
        <Banner
          tone="red"
          action={
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          {query.error.message}
        </Banner>
      )}
      {(query.data || !query.error) && (
        <DataTable
          label="Recipients"
          columns={columnsFor(type, versions)}
          rows={rows}
          rowId={(row) => row.id}
          rowName={(row) => row.email}
          onRowOpen={(row) => setOpen(row.id)}
          noun="recipients"
          total={total}
          loading={query.isPending}
          refreshing={query.isPlaceholderData}
          skeletonRows={6}
          toolbar={
            <TableToolbar
              search={
                <TableSearch
                  label="Search recipients by email"
                  value={text}
                  onValueChange={(value) => search(value.slice(0, 254))}
                />
              }
              action={
                <Button
                  size="sm"
                  variant="outline"
                  loading={exporting}
                  leading={<Download size={16} aria-hidden="true" />}
                  onClick={exportRows}
                >
                  Export CSV
                </Button>
              }
            >
              <FilterChips label="Filter recipients">
                {filters
                  .filter(([value, , count]) => value === type || !value || count(counts))
                  .map(([value, label, count]) => (
                    <FilterChip
                      key={value}
                      selected={value === type}
                      count={count(counts)}
                      onSelectedChange={() => change({ people: value, link: '', reason: '' })}
                    >
                      {label}
                    </FilterChip>
                  ))}
              </FilterChips>
              {link && (
                <AppliedFilter name="Link" operator="is" onRemove={() => change({ link: '' })}>
                  {link.replace(/^https?:\/\//, '')}
                </AppliedFilter>
              )}
              {reason && (
                <AppliedFilter name="Reason" operator="is" onRemove={() => change({ reason: '' })}>
                  {reason}
                </AppliedFilter>
              )}
            </TableToolbar>
          }
          empty={
            type || email || link || reason ? (
              <EmptyState
                kind="no-results"
                size="compact"
                title="No recipients match."
                action={
                  <Button size="sm" variant="outline" onClick={clear}>
                    Show everyone
                  </Button>
                }
              />
            ) : (
              <EmptyState size="compact" title="No recipients yet">
                People appear here as soon as the campaign reaches them.
              </EmptyState>
            )
          }
          footer={
            rows.length > 0 && (
              <div className={styles.pages}>
                <span>
                  {formatNumber(first)}–{formatNumber(last)}
                  {total !== undefined && ` of ${formatNumber(total)}`}
                </span>
                {paged && (
                  <span className={styles.steps}>
                    <IconButton
                      size="sm"
                      label="Previous page"
                      disabled={!cursors.length || query.isPlaceholderData}
                      onClick={() => setCursors(cursors.slice(0, -1))}
                    >
                      <ChevronLeft size={16} aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label="Next page"
                      disabled={!query.data?.has_more || query.isPlaceholderData}
                      onClick={() => setCursors([...cursors, rows.at(-1)!.id])}
                    >
                      <ChevronRight size={16} aria-hidden="true" />
                    </IconButton>
                  </span>
                )}
              </div>
            )
          }
        />
      )}
      <Drawer open={person !== undefined} onOpenChange={() => setOpen(undefined)}>
        {person && (
          <PersonDrawer
            person={person}
            campaign={campaign}
            position={`${formatNumber(first + index)}${total === undefined ? '' : ` of ${formatNumber(total)}`}`}
            onPrevious={index > 0 ? () => setOpen(rows[index - 1]!.id) : undefined}
            onNext={index < rows.length - 1 ? () => setOpen(rows[index + 1]!.id) : undefined}
          />
        )}
      </Drawer>
    </section>
  );
}

function PersonDrawer({
  person,
  campaign,
  position,
  onPrevious,
  onNext,
}: {
  person: Recipient;
  campaign: { id: string; name?: string; sender?: string };
  position: string;
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const { label, tone } = outcomeOf(person.outcome);
  return (
    <DrawerContent side="right" aria-describedby={undefined}>
      <DrawerHeader
        title={person.email}
        description={`Recipient ${position}`}
        actions={
          <>
            <IconButton
              size="sm"
              label="Previous person"
              disabled={!onPrevious}
              onClick={onPrevious}
            >
              <ChevronUp size={16} aria-hidden="true" />
            </IconButton>
            <IconButton size="sm" label="Next person" disabled={!onNext} onClick={onNext}>
              <ChevronDown size={16} aria-hidden="true" />
            </IconButton>
          </>
        }
      />
      <Person key={person.id} person={person} campaign={campaign} status={{ label, tone }} />
    </DrawerContent>
  );
}

function Person({
  person,
  campaign,
  status,
}: {
  person: Recipient;
  campaign: { id: string; name?: string; sender?: string };
  status: { label: string; tone: Tone };
}) {
  const contact = person.contact_id ?? undefined;
  const emails = useQuiet<PersonEmail[]>(contact && `contacts/${contact}/activity`);
  const email = emails.data?.find((item) => item.broadcast_id === campaign.id);
  return (
    <>
      <DrawerBody>
        <div className={styles.person}>
          <div className={styles.who}>
            <Avatar name={nameOf(person.email)} size="lg" decorative />
            <div>
              <strong>{campaign.name ?? 'This campaign'}</strong>
              {email && <span>{email.subject}</span>}
            </div>
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
          </div>
          {person.reason && <Banner tone="amber">{person.reason}</Banner>}
          {email ? (
            <Story emailId={email.id} sender={campaign.sender} />
          ) : contact && emails.isPending ? (
            <SkeletonSwap loading skeleton={<StorySkeleton />}>
              {null}
            </SkeletonSwap>
          ) : (
            emails.error &&
            !isMissing(emails.error) && (
              <Banner
                tone="red"
                action={
                  <Button size="sm" variant="outline" onClick={() => void emails.refetch()}>
                    Try again
                  </Button>
                }
              >
                {emails.error.message}
              </Banner>
            )
          )}
          <section className={styles.section}>
            <h3>Details</h3>
            <KeyValueList>
              {campaign.name && <KeyValue label="Campaign">{campaign.name}</KeyValue>}
              {person.variant && <KeyValue label="Version">{person.variant}</KeyValue>}
              {email && (
                <KeyValue label="Email id" mono copy={email.id}>
                  {email.id}
                </KeyValue>
              )}
            </KeyValueList>
          </section>
        </div>
      </DrawerBody>
      {(email || contact) && (
        <DrawerFooter>
          {email && (
            <Button
              variant="outline"
              href={`/emails/${email.id}`}
              leading={<Eye size={16} aria-hidden="true" />}
            >
              See the email
            </Button>
          )}
          {contact && (
            <Button variant="primary" href={`/audience/contacts/${contact}`}>
              View contact
            </Button>
          )}
        </DrawerFooter>
      )}
    </>
  );
}

const time = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
const times = (count: number) => (count === 1 ? 'Once' : `${formatNumber(count)} times`);

function Story({ emailId, sender }: { emailId: string; sender?: string }) {
  const query = useApi<{ data: EmailMoment[] }>(`platform/emails/${emailId}/timeline`);
  const events = personEvents(query.data?.data ?? [], sender);
  const opens = events.filter(({ name }) => name.startsWith('Opened'));
  const clicks = events.filter(({ name }) => name === 'Clicked');
  const sent = events.find(({ name }) => name === 'Sent');
  if (query.error)
    return (
      <Banner
        tone="red"
        action={
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      >
        {query.error.message}
      </Banner>
    );
  const facts = [
    ['Opened', opens.length ? times(opens.length) : 'Not yet'],
    ['Clicked', clicks.length ? times(clicks.length) : 'Not yet'],
    [
      'First opened',
      opens[0] && sent
        ? `After ${duration(Math.max(0, Date.parse(opens[0].at) - Date.parse(sent.at)))}`
        : '—',
    ],
  ] as const;
  return (
    <SkeletonSwap loading={query.isPending} skeleton={<StorySkeleton />}>
      <div className={styles.story}>
        <Tray>
          <TrayCards className={styles.facts}>
            {facts.map(([name, value]) => (
              <Card key={name}>
                <span>{name}</span>
                <strong>{value}</strong>
              </Card>
            ))}
          </TrayCards>
        </Tray>
        {byDay(
          events.map((event) => ({ ...event, created_at: event.at })),
          new Date(),
        ).map(({ label, items }) => (
          <section key={label} className={styles.section}>
            <h3>{label}</h3>
            <EventTimeline>
              {items.map((event, index) => (
                <TimelineEvent
                  key={index}
                  name={event.name}
                  detail={event.detail}
                  tone={event.tone}
                  time={time(event.at)}
                  dateTime={event.at}
                />
              ))}
            </EventTimeline>
          </section>
        ))}
      </div>
    </SkeletonSwap>
  );
}

function StorySkeleton() {
  return (
    <div className={styles.story}>
      <Skeleton height={72} width="100%" />
      <SkeletonText lines={6} />
    </div>
  );
}

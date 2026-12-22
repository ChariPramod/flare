'use client';
import { Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import { momentText } from './campaign-model';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { DataTable, type TableColumn, type TableSort } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { sortRows, type SortValue } from './ds/table-logic';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { count, percent, rateLimits, stateLabels, stateTones } from './operator-types';
import type { OrganizationSummary, OwnerInvite } from './operator-types';
import { message, ProblemBanner, Quiet } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './operator.module.css';

const approvedMail = ({ transactional_approved, marketing_approved }: OrganizationSummary) =>
  transactional_approved && marketing_approved
    ? 'All mail'
    : transactional_approved
      ? 'Transactional'
      : marketing_approved
        ? 'Marketing'
        : 'None';
const pageSize = 25;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Column = TableColumn<OrganizationSummary> & {
  read: (row: OrganizationSummary) => SortValue;
};
const columns: Column[] = [
  { id: 'name', header: 'Organization', read: ({ name }) => name, cell: ({ name }) => name },
  {
    id: 'state',
    header: 'Sending',
    kind: 'pill',
    width: 136,
    read: ({ state }) => stateLabels[state],
    cell: ({ state }) => <StatusPill tone={stateTones[state]}>{stateLabels[state]}</StatusPill>,
  },
  {
    id: 'approved_for',
    header: 'Approved mail',
    width: 132,
    read: approvedMail,
    cell: approvedMail,
  },
  {
    id: 'recipients_24h',
    header: '24 hours',
    kind: 'number',
    width: 98,
    read: ({ recipients_24h }) => recipients_24h,
    cell: ({ recipients_24h }) => count(recipients_24h),
  },
  {
    id: 'recipients_30d',
    header: '30 days',
    kind: 'number',
    width: 94,
    read: ({ recipients_30d }) => recipients_30d,
    cell: ({ recipients_30d }) => count(recipients_30d),
  },
  {
    id: 'bounce_rate',
    header: 'Bounces',
    kind: 'number',
    width: 98,
    read: ({ bounce_rate }) => bounce_rate,
    cell: (row) => <Rate value={row.bounce_rate} limit={rateLimits.bounce} row={row} />,
  },
  {
    id: 'complaint_rate',
    header: 'Complaints',
    kind: 'number',
    width: 118,
    read: ({ complaint_rate }) => complaint_rate,
    cell: (row) => <Rate value={row.complaint_rate} limit={rateLimits.complaint} row={row} />,
  },
  {
    id: 'daily_limit',
    header: 'Daily limit',
    kind: 'number',
    width: 112,
    read: ({ daily_limit }) => daily_limit,
    cell: ({ daily_limit }) => count(daily_limit),
  },
  {
    id: 'per_minute_limit',
    header: 'Per minute',
    kind: 'number',
    width: 112,
    read: ({ per_minute_limit }) => per_minute_limit,
    cell: ({ per_minute_limit }) => count(per_minute_limit),
  },
  {
    id: 'verified_domains',
    header: 'Domains',
    kind: 'number',
    width: 100,
    read: ({ verified_domains }) => verified_domains,
    cell: ({ verified_domains }) => count(verified_domains),
  },
  {
    id: 'members',
    header: 'Members',
    kind: 'number',
    width: 100,
    read: ({ members }) => members,
    cell: ({ members }) => count(members),
  },
  {
    id: 'created_at',
    header: 'Created',
    kind: 'number',
    width: 116,
    read: ({ created_at }) => Date.parse(created_at),
    cell: ({ created_at }) =>
      new Date(created_at).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
  },
];

export function OperatorOrganizations() {
  const [search, setSearch] = useState('');
  const [request, setRequest] = useState({ q: '', page: 1 });
  const [sort, setSort] = useState<TableSort | null>(null);
  const [open, setOpen] = useState(false);
  const { q, page } = request;
  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(() => setRequest({ q: search, page: 1 }), 250);
    return () => clearTimeout(timer);
  }, [search, q]);
  const query = useApi<{ data: OrganizationSummary[]; total: number }>(
    `operator/organizations?limit=${pageSize}&page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
    30000,
    true,
  );
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const read = columns.find(({ id }) => id === sort?.column)?.read;
  const shown = sort && read ? sortRows(rows, sort.direction, read) : rows;
  const retry = (
    <Button
      size="sm"
      variant="outline"
      loading={query.isFetching}
      onClick={() => void query.refetch()}
    >
      Retry
    </Button>
  );
  return (
    <PageBody className={styles.wide}>
      <PageHeader
        title="Organizations"
        description="Every client workspace on this platform, and how its mail is doing."
        primary={{
          label: 'New organization',
          icon: <Plus size={16} aria-hidden="true" />,
          onSelect: () => setOpen(true),
        }}
      />
      {rows.length > 0 && (
        <ProblemBanner
          title="Refresh failed, showing the last results"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <DataTable
        label="Organizations"
        noun="organizations"
        density="compact"
        rows={shown}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        rowHref={({ id }) => `/operator/organizations/${id}`}
        total={total}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        columns={columns.map((column) => ({ ...column, sortable: true }))}
        sort={sort}
        onSortChange={setSort}
        toolbar={
          <TableToolbar
            search={
              <TableSearch
                label="Search organizations…"
                value={search}
                loading={query.isFetching && search !== ''}
                onValueChange={setSearch}
              />
            }
          />
        }
        empty={
          query.error ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title="Organizations could not be loaded"
              action={retry}
            >
              {message(query.error)}
            </EmptyState>
          ) : q ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title={`No organization matches “${q}”`}
              action={
                <Button size="sm" variant="outline" onClick={() => setSearch('')}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <EmptyState
              picture={<EmptyPicture name="contacts" />}
              title="No client yet"
              action={
                <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
                  Add the first organization
                </Button>
              }
            >
              Create a client organization and invite its first owner.
            </EmptyState>
          )
        }
        footer={
          total > 0 && (
            <Pagination
              aria-label="Organizations pages"
              page={page}
              total={total}
              pageSize={pageSize}
              onPageChange={(next) => setRequest({ q, page: next })}
            />
          )
        }
      />
      <Quiet>
        Recipients count real mail handed to a transport. Bounce and complaint rates cover the last
        30 days; red means above {percent(rateLimits.bounce)} bounces or{' '}
        {percent(rateLimits.complaint)} complaints.
        {total > pageSize && ' Sorting orders the organizations on this page.'}
      </Quiet>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <Onboard />
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

function Rate({
  value,
  limit,
  row,
}: {
  value: number | null;
  limit: number;
  row: OrganizationSummary;
}) {
  if (row.recipients_30d === 0) return <span className={styles.muted}>–</span>;
  const high = value !== null && value > limit;
  return (
    <span className={high ? styles.bad : undefined}>
      {percent(value)}
      {high && <span className="visually-hidden">, above the limit</span>}
    </span>
  );
}

function Onboard() {
  const create = useAction<{ id: string; name: string; invite: OwnerInvite }>(
    'operator/organizations',
    'POST',
    false,
    { successMessage: 'Organization created' },
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [checked, setChecked] = useState(false);
  const nameProblem = name.trim() ? '' : 'Enter the client’s name.';
  const emailProblem = emailPattern.test(email.trim())
    ? ''
    : 'Enter an email address, like owner@client.com.';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!nameProblem && !emailProblem)
      create.mutate({ name: name.trim(), owner_email: email.trim() });
  };
  if (create.data)
    return (
      <>
        <DialogHeader
          title={`${create.data.name} is ready`}
          description="It has a Development and a Production environment, and it cannot send until you approve it."
        />
        <DialogBody>
          <InviteResult invite={create.data.invite} />
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Done</Button>
          </DialogClose>
          <Button variant="primary" href={`/operator/organizations/${create.data.id}`}>
            Open organization
          </Button>
        </DialogFooter>
      </>
    );
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="New organization"
        description="Create a client organization and invite its first owner."
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Organization name" error={checked && nameProblem}>
            <Input
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field
            label="First owner’s email"
            help="They get a link to set a password and sign in. It works once, for 7 days."
            error={checked && emailProblem}
          >
            <Input
              type="email"
              autoComplete="off"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <ProblemBanner title="The organization was not created" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={create.isPending}>
          Create and invite
        </Button>
      </DialogFooter>
    </form>
  );
}

export function InviteResult({ invite }: { invite: OwnerInvite }) {
  return (
    <div className={styles.invite}>
      <p role="status">
        {invite.email_sent
          ? `We emailed the invitation to ${invite.email}. You can also share this link.`
          : `The invitation was not emailed. Send this link to ${invite.email} yourself.`}
      </p>
      <div className={styles.link}>
        <code>{invite.accept_url}</code>
        <CopyButton value={invite.accept_url} label="Copy invitation link" size="xs" />
      </div>
      <p className={styles.muted}>
        This link is shown once. It expires {momentText(invite.expires_at)}.
      </p>
    </div>
  );
}

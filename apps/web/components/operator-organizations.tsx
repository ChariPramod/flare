'use client';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, useAction } from '../lib/api';
import { momentText } from './campaign-model';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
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
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { count, percent, rateLimits, stateLabels, stateTones } from './operator-types';
import type { OrganizationList, OrganizationSummary, OwnerInvite } from './operator-types';
import { readPage, useTyped, writeAddress } from './sending-list';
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

const uncounted = <span className={styles.muted}>Unknown</span>;
const known = (value: number | null) => (value === null ? uncounted : count(value));
const columns: TableColumn<OrganizationSummary>[] = [
  {
    id: 'name',
    header: 'Organization',
    sortable: true,
    cell: ({ name }) => name,
  },
  {
    id: 'state',
    header: 'Sending',
    kind: 'pill',
    width: 136,
    cell: ({ state }) => <StatusPill tone={stateTones[state]}>{stateLabels[state]}</StatusPill>,
  },
  {
    id: 'bounce_rate',
    header: 'Bounces',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: (row) => <Rate value={row.bounce_rate} limit={rateLimits.bounce} row={row} />,
  },
  {
    id: 'complaint_rate',
    header: 'Complaints',
    kind: 'number',
    width: 124,
    sortable: true,
    cell: (row) => <Rate value={row.complaint_rate} limit={rateLimits.complaint} row={row} />,
  },
  {
    id: 'recipients_30d',
    header: 'Sent, 30 days',
    kind: 'number',
    width: 138,
    sortable: true,
    cell: ({ recipients_30d }) => known(recipients_30d),
  },
  {
    id: 'recipients_24h',
    header: 'Sent, 24 h',
    kind: 'number',
    width: 104,
    cell: ({ recipients_24h }) => known(recipients_24h),
  },
  {
    id: 'daily_limit',
    header: 'Daily limit',
    kind: 'number',
    width: 104,
    cell: ({ daily_limit }) => count(daily_limit),
  },
  {
    id: 'per_minute_limit',
    header: 'Per minute',
    kind: 'number',
    width: 104,
    cell: ({ per_minute_limit }) => count(per_minute_limit),
  },
  {
    id: 'approved_for',
    header: 'Approved mail',
    width: 132,
    cell: approvedMail,
  },
  {
    id: 'verified_domains',
    header: 'Verified domains',
    kind: 'number',
    width: 148,
    cell: ({ verified_domains }) => count(verified_domains),
  },
  {
    id: 'members',
    header: 'Members',
    kind: 'number',
    width: 92,
    cell: ({ members }) => count(members),
  },
  {
    id: 'created_at',
    header: 'Created',
    kind: 'number',
    width: 128,
    sortable: true,
    cell: ({ created_at }) =>
      new Date(created_at).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
  },
];
const orderOf = (direction: TableSort['direction']) => (direction === 'ascending' ? 'asc' : 'desc');
const firstDirection = (column: string) => (column === 'name' ? 'ascending' : 'descending');
const byName: TableSort = { column: 'name', direction: 'ascending' };
const readSort = (params: URLSearchParams): TableSort => {
  const column = columns.find(({ id, sortable }) => sortable && id === params.get('sort'));
  if (!column) return byName;
  const order = params.get('order') ?? orderOf(firstDirection(column.id));
  return { column: column.id, direction: order === 'asc' ? 'ascending' : 'descending' };
};
const firstPage = { page: '', after: '', before: '' };
const cannotSort = (error: unknown) =>
  error instanceof ApiError && error.body.name === 'sort_unavailable';

export const listPlace = { href: '/operator' };

function useOrganizations(search: string, sort: TableSort, cursor: Record<string, string>) {
  const client = useQueryClient();
  const base = { limit: String(pageSize), ...(search && { search }) };
  const path = `platform/operator/organizations?${new URLSearchParams({
    ...base,
    sort: sort.column,
    order: orderOf(sort.direction),
    ...cursor,
  })}`;
  const queryKey = ['api', path];
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const read = (from: string) =>
        api<OrganizationList>(from, 'GET', undefined, undefined, signal);
      try {
        return { ...(await read(path)), unsorted: false };
      } catch (error) {
        const last = client.getQueryData<{ unsorted: boolean }>(queryKey);
        if (!cannotSort(error) || last?.unsorted === false) throw error;
        const plain = await read(`platform/operator/organizations?${new URLSearchParams(base)}`);
        return { ...plain, unsorted: true };
      }
    },
    refetchInterval: 30000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function OperatorOrganizations() {
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const search = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const before = after ? '' : (params.get('before') ?? '');
  const wanted = readSort(params);
  const [typed, type] = useTyped(search, (q) => writeAddress('', { ...firstPage, q }));
  const address = params.toString();
  useEffect(() => {
    listPlace.href = address ? `/operator?${address}` : '/operator';
  }, [address]);
  const query = useOrganizations(search, wanted, {
    ...(after && { after }),
    ...(before && { before }),
  });
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const unsorted = Boolean(query.data?.unsorted && !query.isPlaceholderData);
  const inside = Boolean(after || before);
  const page = inside && !unsorted ? readPage(params.get('page') ?? '') : 1;
  const moved = inside && query.error instanceof ApiError && query.error.status === 422;
  const missing = rows.some(
    ({ recipients_30d, bounce_rate }) => recipients_30d === null || bounce_rate === null,
  );
  const sorted = columns.find(({ id }) => id === wanted.column)!.header.toLowerCase();
  const turn = (next: number) => {
    if (query.isPlaceholderData) return;
    const cursor =
      next <= 1 || !rows.length
        ? firstPage
        : {
            page: String(next),
            after: next > page ? rows.at(-1)!.id : '',
            before: next > page ? '' : rows[0]!.id,
          };
    writeAddress('', { ...cursor, ...(unsorted && { sort: '', order: '' }) }, 'push');
  };
  const retry = (
    <Button
      size="sm"
      variant="outline"
      loading={query.isFetching}
      onClick={() => void query.refetch()}
    >
      {unsorted ? 'Try again' : 'Retry'}
    </Button>
  );
  const toFirstPage = (
    <Button size="sm" variant="outline" onClick={() => writeAddress('', firstPage)}>
      Back to the first page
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
      {unsorted ? (
        <Banner tone="amber" title={`Not sorted by ${sorted}`} action={retry}>
          Counting the mail of every organization takes too long right now, so this list is sorted
          by name. A search makes it shorter and faster to count.
        </Banner>
      ) : (
        missing && (
          <Banner tone="amber" title="Some counts are unknown" action={retry}>
            Counting them took too long. Everything else in this list is current.
          </Banner>
        )
      )}
      <DataTable
        label="Organizations"
        noun="organizations"
        density="compact"
        rows={rows}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        rowHref={({ id }) => `/operator/organizations/${id}`}
        total={total}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        columns={columns}
        sort={unsorted ? byName : wanted}
        onSortChange={({ column, direction }) =>
          writeAddress('', {
            ...firstPage,
            sort: column === 'name' && direction === 'ascending' ? '' : column,
            order: direction === firstDirection(column) ? '' : orderOf(direction),
          })
        }
        toolbar={
          <TableToolbar
            search={
              <TableSearch
                label="Search organizations…"
                value={typed}
                loading={query.isPlaceholderData && search !== ''}
                onValueChange={type}
              />
            }
          />
        }
        empty={
          query.error && !moved ? (
            <EmptyState
              kind="failure"
              picture={<EmptyPicture name="events" />}
              title="Organizations could not be loaded"
              action={retry}
            >
              {message(query.error)}
            </EmptyState>
          ) : inside ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title="This page has moved"
              action={toFirstPage}
            >
              The list changed since you opened it.
            </EmptyState>
          ) : search ? (
            <EmptyState
              kind="no-results"
              picture={<EmptyPicture name="search" />}
              title={`No organization matches “${search}”`}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => writeAddress('', { ...firstPage, q: '' })}
                >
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
          rows.length > 0 && (
            <Pagination
              aria-label="Organizations pages"
              page={page}
              total={total}
              pageSize={pageSize}
              jump={false}
              onPageChange={turn}
            />
          )
        }
      />
      <Quiet>
        Sent counts real mail handed to a transport. Bounce and complaint rates cover the last 30
        days; red means above {percent(rateLimits.bounce)} bounces or{' '}
        {percent(rateLimits.complaint)} complaints.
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
  if (value === null) return uncounted;
  const high = value > limit;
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

'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { date, useAction, useApi } from '../lib/api';
import { Badge, Button, CopyButton, DataTable, ErrorBox, Field, Modal } from './ui';
import { count, percent, stateLabels, stateTones } from './operator-types';
import type { OrganizationSummary, OwnerInvite } from './operator-types';
import styles from './operator.module.css';

const approvedFor = (row: OrganizationSummary) =>
  [
    row.transactional_approved ? 'Transactional' : '',
    row.marketing_approved ? 'Marketing' : '',
  ].filter(Boolean);

const pageSize = 25;

export function OperatorOrganizations() {
  const [search, setSearch] = useState('');
  const [request, setRequest] = useState({ q: '', page: 1 });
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
  const [open, setOpen] = useState(false);
  return (
    <div className={`${styles.stack} ${styles.dense}`}>
      <div className={styles.toolbar}>
        <Button className="primary" onClick={() => setOpen(true)}>
          <Plus size={15} aria-hidden="true" />
          New organization
        </Button>
      </div>
      <DataTable
        label="Organizations"
        searchMode="external"
        searchPlaceholder="Search organizations…"
        searchValue={search}
        onSearchChange={setSearch}
        paginate={false}
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={rows}
        columns={[
          {
            accessorKey: 'name',
            header: 'Organization',
            cell: ({ row }) => (
              <Link className="strong" href={`/operator/organizations/${row.original.id}`}>
                {row.original.name}
              </Link>
            ),
          },
          {
            id: 'state',
            accessorFn: (row) => stateLabels[row.state],
            header: 'Sending',
            cell: ({ row }) => (
              <Badge tone={stateTones[row.original.state]}>{stateLabels[row.original.state]}</Badge>
            ),
          },
          {
            id: 'approved_for',
            accessorFn: (row) => approvedFor(row).join(', '),
            header: 'Approved mail',
            cell: ({ getValue }) => getValue<string>() || <span className="muted">None</span>,
          },
          {
            accessorKey: 'recipients_24h',
            header: '24 hours',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <span className={styles.number}>{count(row.original.recipients_24h)}</span>
            ),
          },
          {
            accessorKey: 'recipients_30d',
            header: '30 days',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <span className={styles.number}>{count(row.original.recipients_30d)}</span>
            ),
          },
          {
            accessorKey: 'bounce_rate',
            header: 'Bounces',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <Rate value={row.original.bounce_rate} limit={0.04} total={row.original} />
            ),
          },
          {
            accessorKey: 'complaint_rate',
            header: 'Complaints',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <Rate value={row.original.complaint_rate} limit={0.0008} total={row.original} />
            ),
          },
          {
            accessorKey: 'daily_limit',
            header: 'Limits',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <span className={styles.number}>
                {count(row.original.daily_limit)}/day
                <small className="muted block">{count(row.original.per_minute_limit)}/min</small>
              </span>
            ),
          },
          {
            accessorKey: 'verified_domains',
            header: 'Domains',
            enableGlobalFilter: false,
          },
          { accessorKey: 'members', header: 'Members', enableGlobalFilter: false },
          {
            accessorKey: 'created_at',
            header: 'Created',
            enableGlobalFilter: false,
            cell: ({ row }) => (
              <span className={styles.number}>
                {new Date(row.original.created_at).toLocaleDateString()}
              </span>
            ),
          },
        ]}
      />
      <div className="server-pages">
        <span>
          {rows.length
            ? `${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + rows.length} of ${total.toLocaleString()} ${total === 1 ? 'organization' : 'organizations'}`
            : 'No organizations to show'}
        </span>
        <Button
          disabled={page === 1 || query.isFetching}
          onClick={() => setRequest({ q, page: page - 1 })}
        >
          Previous
        </Button>
        <Button
          disabled={page * pageSize >= total || query.isFetching}
          onClick={() => setRequest({ q, page: page + 1 })}
        >
          Next
        </Button>
      </div>
      <p className="small muted">
        Recipients count real mail handed to a transport. Bounce and complaint rates cover the last
        30 days.
      </p>
      {open && <Onboard close={() => setOpen(false)} />}
    </div>
  );
}

function Rate({
  value,
  limit,
  total,
}: {
  value: number | null;
  limit: number;
  total: OrganizationSummary;
}) {
  if (total.recipients_30d === 0) return <span className="muted">—</span>;
  return (
    <span className={`${styles.number} ${value !== null && value > limit ? styles.warn : ''}`}>
      {percent(value)}
    </span>
  );
}

function Onboard({ close }: { close: () => void }) {
  const create = useAction<{ id: string; name: string; invite: OwnerInvite }>(
    'operator/organizations',
    'POST',
    false,
    { successMessage: 'Organization created' },
  );
  const created = create.data;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      pending={create.isPending}
      title={created ? `${created.name} is ready` : 'New organization'}
      description={
        created
          ? 'It has a Development and a Production environment, and it cannot send until you approve it.'
          : 'Create a client organization and invite its first owner.'
      }
    >
      {created ? (
        <>
          <InviteResult invite={created.invite} />
          <div className="dialog-actions">
            <Link className="button primary" href={`/operator/organizations/${created.id}`}>
              Open organization
            </Link>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <Field label="Organization name">
            <input name="name" required maxLength={120} autoComplete="off" />
          </Field>
          <Field
            label="First owner’s email"
            hint="They get a link to set a password and sign in. It works once, for 7 days."
          >
            <input name="owner_email" type="email" required maxLength={254} autoComplete="off" />
          </Field>
          <ErrorBox error={create.error} />
          <div className="dialog-actions">
            <Button className="primary" disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create and invite'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function InviteResult({ invite }: { invite: OwnerInvite }) {
  return (
    <>
      <p role="status">
        {invite.email_sent
          ? `We emailed the invitation to ${invite.email}. You can also share this link.`
          : `The invitation was not emailed. Send this link to ${invite.email} yourself.`}
      </p>
      <div className="secret-box">
        <code>{invite.accept_url}</code>
        <CopyButton value={invite.accept_url} label="Copy invitation link" />
      </div>
      <p className="small muted">This link is shown once. It expires {date(invite.expires_at)}.</p>
    </>
  );
}

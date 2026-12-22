'use client';
import { Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, useAction, useApi } from '../lib/api';
import { Badge, type Tone } from './ds/badge';
import { Button, IconButton } from './ds/button';
import { RowActions, TableTitle } from './ds/data-table';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { FilterChip, FilterChips } from './ds/filter-chip';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { ListTable, writeAddress, type ListColumn } from './sending-list';
import { ProblemBanner, Quiet, ReadOnly, When, words } from './sending-parts';
import styles from './sending.module.css';

type Suppression = { email: string; reason: string; protected?: boolean; created_at: string };
const listLimit = 100;
const tones: Record<string, Tone> = {
  bounce: 'red',
  bounced: 'red',
  hard_bounce: 'red',
  complaint: 'red',
  complained: 'red',
  unsubscribe: 'amber',
  unsubscribed: 'amber',
};
const removable = (row: Suppression) => row.reason === 'manual' && !row.protected;

export function Suppressions({ writable }: { writable: boolean }) {
  const query = useApi<Suppression[]>('suppressions');
  const reason = useSearchParams().get('reason') ?? '';
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Suppression>();
  const [confirming, setConfirming] = useState(false);
  const rows = query.data ?? [];
  const counts = new Map<string, number>(reason ? [[reason, 0]] : []);
  for (const row of rows) counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1);
  const show = (next: string) => writeAddress('', { reason: next, page: '' });
  const columns: ListColumn<Suppression>[] = [
    {
      id: 'email',
      header: 'Email',
      sortable: true,
      read: (row) => row.email,
      cell: (row) => <TableTitle title={<span title={row.email}>{row.email}</span>} />,
    },
    {
      id: 'reason',
      header: 'Reason',
      width: 200,
      sortable: true,
      read: (row) => row.reason,
      cell: (row) => (
        <span className={styles.tags}>
          <Badge tone={tones[row.reason] ?? 'neutral'}>{words(row.reason)}</Badge>
          {row.protected && <Badge variant="outline">Protected</Badge>}
        </span>
      ),
    },
    {
      id: 'created_at',
      header: 'Added',
      width: 160,
      sortable: true,
      firstSort: 'descending',
      read: (row) => Date.parse(row.created_at),
      cell: (row) => <When at={row.created_at} />,
    },
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 72,
            cell: (row: Suppression) => (
              <RowActions>
                {removable(row) && (
                  <IconButton
                    label={`Remove suppression for ${row.email}`}
                    size="sm"
                    onClick={() => {
                      setRemoving(row);
                      setConfirming(true);
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </IconButton>
                )}
              </RowActions>
            ),
          },
        ]
      : []),
  ];
  return (
    <PageBody>
      <PageHeader
        title="Suppressions"
        description="Protected addresses across every domain and environment in your organization."
        primary={
          writable
            ? {
                label: 'Add suppression',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setAdding(true),
              }
            : undefined
        }
      />
      {!writable && (
        <ReadOnly>
          You can see who is suppressed and why. Adding or removing an address needs the editor,
          admin or owner role.
        </ReadOnly>
      )}
      <ListTable
        label="Suppressions"
        noun="addresses"
        query={query}
        rows={query.data}
        columns={columns}
        rowId={(row) => row.email}
        firstSort={{ column: 'created_at', direction: 'descending' }}
        searchLabel="Search suppressions…"
        searchText={(row) => `${row.email} ${words(row.reason)}`}
        keep={(row) => !reason || row.reason === reason}
        filtered={Boolean(reason)}
        onClearFilters={() => show('')}
        filters={
          rows.length > 0 && (
            <FilterChips label="Reason">
              <FilterChip selected={!reason} count={rows.length} onSelectedChange={() => show('')}>
                All
              </FilterChip>
              {[...counts].map(([value, count]) => (
                <FilterChip
                  key={value}
                  selected={reason === value}
                  count={count}
                  onSelectedChange={(selected) => show(selected ? value : '')}
                >
                  {words(value)}
                </FilterChip>
              ))}
            </FilterChips>
          )
        }
        empty={
          <EmptyState
            picture={<EmptyPicture name="contacts" />}
            title="No suppressed address"
            action={
              writable && (
                <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                  Add an address
                </Button>
              )
            }
          >
            Flare adds an address here after a hard bounce or a spam complaint, and stops sending to
            it.
          </EmptyState>
        }
      />
      {rows.some((row) => !removable(row)) && (
        <Quiet>
          Only addresses added by hand can be removed here. Restrictions from a provider need a
          review by your platform operator.
        </Quiet>
      )}
      {rows.length >= listLimit && (
        <Quiet>
          This list holds the latest {formatNumber(listLimit)} addresses. Search and counts cover
          those only.
        </Quiet>
      )}
      <AddSuppression open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Remove suppression?"
        description={`${removing?.email ?? 'This address'} can receive your email again. Remove this manually added suppression only when the recipient expects mail.`}
        confirmLabel="Remove suppression"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(`suppressions/${encodeURIComponent(removing!.email)}`, 'DELETE');
          await query.refetch();
        }}
      />
    </PageBody>
  );
}

function AddSuppression({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useAction('suppressions', 'POST', false, { successMessage: 'Address suppressed' });
  const [email, setEmail] = useState('');
  const [problem, setProblem] = useState('');
  const close = () => {
    create.reset();
    setEmail('');
    setProblem('');
    onOpenChange(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    const found = address ? emailProblem(address) : 'Enter the address to suppress';
    if (found) return setProblem(`${found}.`);
    create.mutate({ email: address }, { onSuccess: close });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else if (!create.isPending) close();
      }}
    >
      <DialogContent>
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogHeader
            title="Suppress an address"
            description="Messages to this address will be skipped across your organization."
            closeDisabled={create.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Email" error={problem}>
                <Input
                  type="email"
                  name="email"
                  value={email}
                  autoComplete="off"
                  placeholder="name@company.com"
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setProblem('');
                  }}
                />
              </Field>
              <ProblemBanner title="The address was not suppressed" error={create.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Add suppression
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

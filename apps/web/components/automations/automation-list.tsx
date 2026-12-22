'use client';

import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../../lib/api';
import { shortMoment } from '../campaign-model';
import styles from '../content-pages.module.css';
import { Failure, NothingFound, useRows } from '../content-parts';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Pagination } from '../ds/pagination';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { Field, Input } from '../ds/text-field';
import { ProblemBanner } from '../sending-parts';
import type { Definition } from './sequence';
import { AutomationStatus } from './status';
import type { Automation } from './use-automation-draft';

const initial: Definition = {
  trigger: 'contact.created',
  entry: 'wait',
  steps: [{ id: 'wait', name: 'Wait a minute', type: 'wait', seconds: 60, next: null }],
};

const columns: TableColumn<Automation>[] = [
  {
    id: 'name',
    header: 'Automation',
    sortable: true,
    cell: (row) => <TableTitle title={<span title={row.name}>{row.name}</span>} />,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 120,
    sortable: true,
    cell: (row) => <AutomationStatus automation={row} />,
  },
  {
    id: 'trigger',
    header: 'Starts with',
    width: 200,
    sortable: true,
    cell: ({ definition: { trigger } }) => (
      <span className={styles.identifier} title={trigger}>
        {trigger}
      </span>
    ),
  },
  {
    id: 'steps',
    header: 'Steps',
    kind: 'number',
    width: 88,
    sortable: true,
    cell: ({ definition }) => <TableNumber value={definition.steps.length} />,
  },
  {
    id: 'runs',
    header: 'Runs',
    kind: 'number',
    width: 96,
    sortable: true,
    firstSort: 'descending',
    cell: ({ runs }) => <TableNumber value={runs ?? null} />,
  },
  {
    id: 'updated',
    header: 'Last saved',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    cell: ({ updated_at }) =>
      updated_at ? (
        <time dateTime={updated_at} className={styles.date}>
          {shortMoment(updated_at)}
        </time>
      ) : (
        <TableNumber value={null} />
      ),
  },
];

function CreateAutomation({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const create = useAction<Automation>('automations', 'POST', false, {
    successMessage: 'Automation created',
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, identifier } = Object.fromEntries(new FormData(event.currentTarget));
    create.mutate(
      { name, identifier, definition: initial, enabled: false },
      { onSuccess: ({ id }) => router.push(`/automations/${id}`) },
    );
  };
  const busy = create.isPending || create.isSuccess;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Create automation"
          description="It starts paused. Set up its steps, then turn it on."
          closeDisabled={busy}
        />
        <form className={styles.form} onSubmit={submit}>
          <DialogBody>
            <div className={styles.stack}>
              <Field label="Automation name">
                <Input name="name" required maxLength={120} placeholder="Welcome new customers" />
              </Field>
              <Field
                label="Automation identifier"
                help="Small letters, numbers, - and _. It cannot change later."
              >
                <Input
                  mono
                  name="identifier"
                  required
                  pattern="[a-z][a-z0-9_\-]{1,99}"
                  spellCheck={false}
                  autoCapitalize="none"
                  placeholder="welcome-customers"
                />
              </Field>
              {create.error && <Banner tone="red">{create.error.message}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              Create automation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AutomationList({ editable }: { editable: boolean }) {
  const query = useApi<Automation[]>('automations');
  const [creating, setCreating] = useState(false);
  const [state, setState] = useState<'all' | 'active' | 'paused'>('all');
  const rows = useRows(
    (query.data ?? []).filter(({ enabled }) => state === 'all' || enabled === (state === 'active')),
    {
      text: (row) => `${row.name} ${row.identifier} ${row.definition.trigger}`,
      sorts: {
        name: (row) => row.name,
        status: (row) => Number(row.enabled),
        trigger: (row) => row.definition.trigger,
        steps: (row) => row.definition.steps.length,
        runs: (row) => row.runs ?? null,
        updated: (row) => (row.updated_at ? Date.parse(row.updated_at) : null),
      },
      first: { column: 'updated', direction: 'descending' },
      pageSize: 25,
    },
  );
  const retry = () => void query.refetch();
  const open = () => setCreating(true);
  return (
    <PageBody>
      <PageHeader
        title="Automations"
        description="Emails that go out by themselves when a contact does something."
        primary={
          editable
            ? {
                label: 'Create automation',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: open,
              }
            : undefined
        }
      />
      {query.error && query.data && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          busy={query.isFetching}
          onRetry={retry}
        />
      )}
      {query.data?.length === 0 ? (
        <EmptyState
          className={styles.empty}
          headingLevel={2}
          picture={<EmptyPicture name="events" />}
          title="Let the first emails send themselves"
          action={
            editable && (
              <Button variant="primary" onClick={open}>
                Make an automation
              </Button>
            )
          }
        >
          {editable
            ? 'Welcome a new contact, wait a few days, then ask how it goes. Each contact walks through at their own pace.'
            : 'Automations show up here as soon as someone on your team publishes one.'}
        </EmptyState>
      ) : (
        <DataTable
          label="Automations"
          noun="automations"
          loading={query.isPending}
          columns={columns}
          rows={rows.shown}
          rowId={(row) => row.id}
          rowName={(row) => row.name}
          rowHref={(row) => `/automations/${row.id}`}
          total={rows.total}
          sort={rows.sort}
          onSortChange={rows.setSort}
          toolbar={
            <TableToolbar
              search={
                <TableSearch
                  label="Search automations"
                  value={rows.text}
                  onValueChange={rows.setText}
                />
              }
            >
              <FilterChips label="Status">
                {(['all', 'active', 'paused'] as const).map((value) => (
                  <FilterChip
                    key={value}
                    selected={state === value}
                    onSelectedChange={(on) => setState(on ? value : 'all')}
                  >
                    {{ all: 'All', active: 'Active', paused: 'Paused' }[value]}
                  </FilterChip>
                ))}
              </FilterChips>
            </TableToolbar>
          }
          empty={
            query.error ? (
              <Failure error={query.error} what="Your automations" onRetry={retry} />
            ) : rows.text.trim() ? (
              <NothingFound text={rows.text} onClear={() => rows.setText('')} />
            ) : (
              <EmptyState
                kind="no-results"
                title={`No automation is ${state}`}
                action={
                  <Button variant="outline" onClick={() => setState('all')}>
                    Show all
                  </Button>
                }
              />
            )
          }
          footer={
            rows.total > rows.pageSize ? (
              <Pagination
                page={rows.page}
                total={rows.total}
                pageSize={rows.pageSize}
                onPageChange={rows.setPage}
              />
            ) : undefined
          }
        />
      )}
      {creating && <CreateAutomation onClose={() => setCreating(false)} />}
    </PageBody>
  );
}

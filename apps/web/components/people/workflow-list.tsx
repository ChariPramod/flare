'use client';

import { Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction, useApi, type WorkflowRow } from '../../lib/api';
import { shortMoment } from '../campaign-model';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import { TableTitle } from '../ds/data-table';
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
import { Field, Input } from '../ds/text-field';
import { focusFirstField } from '../first-field';
import { ListTable, writeAddress, type ListColumn } from '../sending-list';
import { ProblemBanner, Quiet, ReadOnly } from '../sending-parts';
import { isMessage, kindName } from '../workflows/steps';
import styles from './people.module.css';
import { slugOf, slugProblem } from './slug';
import { starters } from './workflow-starters';

const most = 100;
const channelsOf = ({ definition }: WorkflowRow) => [
  ...new Set(definition.steps.filter(({ type }) => isMessage(type)).map(({ type }) => type)),
];
const hrefOf = (identifier: string) => `/workflows/${encodeURIComponent(identifier)}`;

const columns: ListColumn<WorkflowRow>[] = [
  {
    id: 'name',
    header: 'Workflow',
    sortable: true,
    read: (row) => row.definition.name,
    cell: (row) => (
      <TableTitle
        title={<span title={row.definition.name}>{row.definition.name}</span>}
        detail={<span className={styles.mono}>{row.identifier}</span>}
      />
    ),
  },
  {
    id: 'channels',
    header: 'Channels',
    width: 240,
    cell: (row) => {
      const channels = channelsOf(row);
      const text = channels.map(kindName).join(', ');
      return channels.length ? (
        <span title={text}>{text}</span>
      ) : (
        <span className={styles.none}>
          {row.definition.steps.length ? 'Sends no message' : 'No steps yet'}
        </span>
      );
    },
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 120,
    sortable: true,
    read: (row) => (row.definition.active ? 'Active' : 'Inactive'),
    cell: (row) => (
      <StatusPill tone={row.definition.active ? 'sage' : 'neutral'}>
        {row.definition.active ? 'Active' : 'Inactive'}
      </StatusPill>
    ),
  },
  {
    id: 'updated_at',
    header: 'Last change',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    read: (row) => Date.parse(row.updated_at),
    cell: (row) => (
      <time dateTime={row.updated_at} className={styles.time}>
        {shortMoment(row.updated_at)}
      </time>
    ),
  },
];

export function Workflows({ editable }: { editable: boolean }) {
  const query = useApi<{ data: WorkflowRow[] }>(`workflows?limit=${most}`);
  const status = useSearchParams().get('status') ?? '';
  const [creating, setCreating] = useState(false);
  const rows = query.data?.data ?? [];
  const active = rows.filter(({ definition }) => definition.active).length;
  const show = (next: string) => writeAddress('', { status: next, page: '' });
  return (
    <PageBody>
      <PageHeader
        title="Workflows"
        description="Each workflow turns one event in your product into messages on the right channels."
        primary={
          editable
            ? {
                label: 'Create workflow',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setCreating(true),
              }
            : undefined
        }
      />
      {!editable && (
        <ReadOnly>
          Workflows are read-only here. Change them in Development with the editor, admin or owner
          role, then publish them to Production.
        </ReadOnly>
      )}
      <ListTable
        label="Workflows"
        noun="workflows"
        lines={2}
        query={query}
        rows={query.data?.data}
        columns={columns}
        rowId={(row) => row.id}
        rowName={(row) => row.definition.name}
        rowHref={(row) => hrefOf(row.identifier)}
        firstSort={{ column: 'updated_at', direction: 'descending' }}
        searchLabel="Search workflows"
        searchText={({ identifier, definition }) =>
          [definition.name, identifier, ...definition.tags].join(' ')
        }
        keep={({ definition }) => !status || definition.active === (status === 'active')}
        filtered={Boolean(status)}
        onClearFilters={() => show('')}
        filters={
          rows.length > 0 && (
            <FilterChips label="Status">
              {[
                ['', 'All', rows.length],
                ['active', 'Active', active],
                ['inactive', 'Inactive', rows.length - active],
              ].map(([value, label, count]) => (
                <FilterChip
                  key={value}
                  selected={status === value}
                  count={count as number}
                  onSelectedChange={(on) => show(on ? String(value) : '')}
                >
                  {label}
                </FilterChip>
              ))}
            </FilterChips>
          )
        }
        empty={
          <EmptyState
            headingLevel={2}
            picture={<EmptyPicture name="campaigns" />}
            title="Create your first workflow"
            action={
              editable && (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
                  Create a workflow
                </Button>
              )
            }
          >
            Start from an example or from nothing. Your product then triggers it with one call.
          </EmptyState>
        }
      />
      {rows.length >= most && (
        <Quiet>This list holds {most} workflows. Search and counts cover those only.</Quiet>
      )}
      <CreateWorkflow open={creating} onOpenChange={setCreating} />
    </PageBody>
  );
}

const nothing = { starter: 'blank', name: '', identifier: '', checked: false };

function CreateWorkflow({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const create = useAction<WorkflowRow>('workflows', 'POST', false, {
    successMessage: 'Workflow created',
  });
  const [draft, setDraft] = useState(nothing);
  const change = (part: Partial<typeof nothing>) => setDraft((now) => ({ ...now, ...part }));
  const rename = (name: string) =>
    change({
      name,
      ...(draft.identifier === slugOf(draft.name) && { identifier: slugOf(name) }),
    });
  const problems = draft.checked
    ? {
        name: draft.name.trim() ? undefined : 'Enter a name.',
        identifier: slugProblem(draft.identifier),
      }
    : {};
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    change({ checked: true });
    const form = event.currentTarget;
    if (!draft.name.trim() || slugProblem(draft.identifier)) {
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    create.mutate(
      {
        steps: [],
        ...starters.find(({ id }) => id === draft.starter)?.definition,
        workflowId: draft.identifier,
        name: draft.name.trim(),
      },
      { onSuccess: (row) => router.push(hrefOf(row.identifier)) },
    );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        if (next) {
          setDraft(nothing);
          create.reset();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent aria-busy={create.isPending || undefined} onOpenAutoFocus={focusFirstField}>
        <DialogHeader
          title="Create workflow"
          description="Name it and choose where to start. You change every step in the editor."
          closeDisabled={create.isPending}
        />
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Workflow name" error={problems.name}>
                <Input
                  autoComplete="off"
                  maxLength={120}
                  placeholder="Welcome new users"
                  value={draft.name}
                  onChange={(event) => rename(event.target.value)}
                />
              </Field>
              <Field
                label="Identifier"
                error={problems.identifier}
                help="Your product triggers the workflow with this. It can’t change later."
              >
                <Input
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.identifier}
                  onChange={(event) => change({ identifier: event.target.value })}
                />
              </Field>
              <ChoiceCards
                label="Start from"
                value={draft.starter}
                onValueChange={(starter) => change({ starter })}
              >
                {starters.map(({ id, title, description }) => (
                  <ChoiceCard key={id} value={id} title={title} description={description} />
                ))}
              </ChoiceCards>
              <ProblemBanner title="The workflow was not created" error={create.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Create workflow
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

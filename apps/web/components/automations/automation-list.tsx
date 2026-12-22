'use client';

import { Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../../lib/api';
import { connectedFilter } from '../../lib/connections';
import { shortMoment } from '../campaign-model';
import { ConnectedFilters } from '../connected-filters';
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
import { Tab, TabPanel, Tabs, TabsList } from '../ds/tabs';
import { Field, Input } from '../ds/text-field';
import { writeAddress } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { EventForm } from './event-fields';
import { EventList } from './event-list';
import { contactCreated } from './events';
import { isEventName, type Definition } from './sequence';
import { AutomationStatus } from './status';
import type { Automation } from './use-automation-draft';

const startingWith = (trigger: string): Definition => ({
  trigger,
  entry: 'wait',
  steps: [{ id: 'wait', name: 'Wait a minute', type: 'wait', seconds: 60, next: null }],
});
const views = ['automations', 'events'] as const;
const states = { active: 'Active', paused: 'Paused' } as const;
const links = ['template_id', 'list_id', 'topic_id'] as const;

export const mentions = ({ steps }: Definition, ids: string[]) =>
  ids.every((id) => steps.some((step) => JSON.stringify(step).includes(id)));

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

function CreateAutomation({ trigger, onClose }: { trigger: string; onClose: () => void }) {
  const router = useRouter();
  const create = useAction<Automation>('automations', 'POST', false, {
    successMessage: 'Automation created',
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, identifier } = Object.fromEntries(new FormData(event.currentTarget));
    create.mutate(
      { name, identifier, definition: startingWith(trigger), enabled: false },
      { onSuccess: ({ id }) => router.push(`/automations/${id}`) },
    );
  };
  const busy = create.isPending || create.isSuccess;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Create automation"
          description={
            trigger === contactCreated
              ? 'It starts paused. Set up its steps, then turn it on.'
              : `It starts with ${trigger}, and paused. Set up its steps, then turn it on.`
          }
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

export function AutomationList({ editable, writable }: { editable: boolean; writable: boolean }) {
  const params = useSearchParams();
  const view = views.find((name) => name === params.get('view')) ?? 'automations';
  const [adding, setAdding] = useState(false);
  const creating = editable && params.get('create') === '1';
  const trigger = params.get('trigger') ?? '';
  const open = () => writeAddress('', { create: '1' });
  return (
    <PageBody>
      <Tabs
        value={view}
        onValueChange={(next) =>
          history.pushState(
            null,
            '',
            next === 'events' ? '/automations?view=events' : '/automations',
          )
        }
        className={styles.list}
      >
        <PageHeader
          title="Automations"
          description={
            view === 'events'
              ? 'What your app tells Flare about a contact. An event starts an automation, or lets a waiting one go on.'
              : 'Emails that go out by themselves when a contact does something.'
          }
          primary={
            view === 'events'
              ? writable
                ? {
                    label: 'Add event',
                    icon: <Plus size={16} aria-hidden="true" />,
                    onSelect: () => setAdding(true),
                  }
                : undefined
              : editable
                ? {
                    label: 'Create automation',
                    icon: <Plus size={16} aria-hidden="true" />,
                    onSelect: open,
                  }
                : undefined
          }
          tabs={
            <TabsList label="Automations and events" data-tour="automations-views">
              <Tab value="automations">Automations</Tab>
              <Tab value="events">Events</Tab>
            </TabsList>
          }
        />
        <TabPanel value="automations" className={styles.list} data-tour="automations-list">
          <AutomationTable editable={editable} onCreate={open} />
        </TabPanel>
        <TabPanel value="events" className={styles.list} data-tour="automations-events">
          <EventList writable={writable} />
        </TabPanel>
      </Tabs>
      {creating && (
        <CreateAutomation
          trigger={isEventName(trigger) ? trigger : contactCreated}
          onClose={() => writeAddress('', { create: '', trigger: '' })}
        />
      )}
      {adding && (
        <EventForm
          open
          onClose={() => setAdding(false)}
          onSaved={(event) => writeAddress('', { event })}
        />
      )}
    </PageBody>
  );
}

function AutomationTable({ editable, onCreate }: { editable: boolean; onCreate: () => void }) {
  const params = useSearchParams();
  const query = useApi<Automation[]>('automations');
  const state = Object.keys(states).find((name) => name === params.get('status')) as
    keyof typeof states | undefined;
  const connected = connectedFilter(params, links);
  const setState = (status: string) => writeAddress('', { status });
  const rows = useRows(
    (query.data ?? []).filter(
      ({ enabled, definition }) =>
        (!state || enabled === (state === 'active')) &&
        mentions(definition, Object.values(connected)),
    ),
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
  return (
    <>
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
              <Button variant="primary" onClick={onCreate}>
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
                <FilterChip selected={!state} onSelectedChange={() => setState('')}>
                  All
                </FilterChip>
                {Object.entries(states).map(([value, label]) => (
                  <FilterChip
                    key={value}
                    selected={state === value}
                    onSelectedChange={(on) => setState(on ? value : '')}
                  >
                    {label}
                  </FilterChip>
                ))}
              </FilterChips>
              <ConnectedFilters
                filter={connected}
                onRemove={(key) => writeAddress('', { [key]: '' })}
              />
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
                title={state ? `No automation here is ${state}` : 'No automation uses it'}
                action={
                  <Button
                    variant="outline"
                    onClick={() =>
                      writeAddress('', {
                        status: '',
                        ...Object.fromEntries(links.map((key) => [key, ''])),
                      })
                    }
                  >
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
    </>
  );
}

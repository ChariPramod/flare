'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { useAction, useApi } from '../lib/api';
import { shortMoment } from './campaign-model';
import { CursorPages, Failure, NothingFound } from './content-parts';
import styles from './content-pages.module.css';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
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
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { LayoutDetail } from './layouts/layout-detail';
import { readOnlyWords } from './read-only-words';
import { useTyped, writeAddress, type CursorPage } from './sending-list';
import { ProblemBanner, ReadOnly } from './sending-parts';

type LayoutRow = {
  id: string;
  identifier: string;
  name: string;
  version: number;
  workflows: number;
  updated_at: string;
};
function CreateLayout({ onClose }: { onClose: () => void }) {
  const create = useAction<{ identifier: string }>('layouts', 'POST', false, {
    successMessage: 'Layout created',
  });
  const router = useRouter();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const created = await create.mutateAsync({
        identifier: data.get('identifier'),
        name: data.get('name'),
        html: '<main>{{{body}}}</main>',
        translations: false,
      });
      router.push(`/layouts/${created.identifier}`);
    } catch {
      return;
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Create layout"
          description="A layout is the frame around your emails: the header, the footer and the colours."
          closeDisabled={create.isPending}
        />
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
          <DialogBody>
            <div className={styles.stack}>
              <Field label="Layout name">
                <Input name="name" required maxLength={120} placeholder="Company wrapper" />
              </Field>
              <Field
                label="Layout identifier"
                help="Small letters, numbers, - and _. It cannot change later."
              >
                <Input
                  mono
                  name="identifier"
                  required
                  pattern="[a-z][a-z0-9_\-]+"
                  spellCheck={false}
                  autoCapitalize="none"
                  placeholder="company-wrapper"
                />
              </Field>
              {create.error && <Banner tone="red">{create.error.message}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Create wrapper
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const columns: TableColumn<LayoutRow>[] = [
  {
    id: 'name',
    header: 'Layout',
    cell: (row) => (
      <TableTitle title={<span title={row.name}>{row.name}</span>} detail={row.identifier} />
    ),
  },
  {
    id: 'used',
    header: 'Used by',
    width: 148,
    cell: (row) =>
      row.workflows
        ? `${row.workflows.toLocaleString()} ${row.workflows === 1 ? 'workflow' : 'workflows'}`
        : 'No workflow',
  },
  {
    id: 'version',
    header: 'Version',
    kind: 'number',
    width: 104,
    cell: (row) => <TableNumber value={row.version} />,
  },
  {
    id: 'updated',
    header: 'Last saved',
    width: 148,
    cell: (row) => (
      <time dateTime={row.updated_at} className={styles.date}>
        {shortMoment(row.updated_at)}
      </time>
    ),
  },
];

export function LayoutsPage({
  id,
  writable,
  editable,
}: {
  id?: string;
  writable: boolean;
  editable: boolean;
}) {
  return id ? (
    <LayoutDetail key={id} id={id} writable={writable} editable={editable} />
  ) : (
    <LayoutList writable={writable} editable={editable} />
  );
}

function LayoutList({ writable, editable }: { writable: boolean; editable: boolean }) {
  const params = useSearchParams();
  const search = params.get('q') ?? '';
  const after = params.get('after') ?? '';
  const [creating, setCreating] = useState(false);
  const query = useApi<CursorPage<LayoutRow>>(
    `platform/layouts?${new URLSearchParams({
      limit: '25',
      ...(search && { search }),
      ...(after && { after }),
    })}`,
    undefined,
    true,
  );
  const [text, type] = useTyped(search, (q) => writeAddress('', { q, after: '' }));
  const rows = query.data?.data ?? [];
  const retry = () => void query.refetch();
  return (
    <PageBody>
      <PageHeader
        title="Layouts"
        description="The shared frame around your workflow emails. A workflow keeps the layout version it was saved with."
        primary={
          editable
            ? {
                label: 'Create layout',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setCreating(true),
              }
            : undefined
        }
      />
      {!editable && <ReadOnly>{readOnlyWords('layouts', writable)}</ReadOnly>}
      {query.error && rows.length > 0 && (
        <ProblemBanner
          title="The list could not be refreshed"
          error={query.error}
          onRetry={retry}
        />
      )}
      {query.data && !query.isPlaceholderData && !rows.length && !search && !after ? (
        <EmptyState
          className={styles.empty}
          headingLevel={2}
          picture={<EmptyPicture name="campaigns" />}
          title="Give every email the same frame"
          action={
            editable && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                Make a layout
              </Button>
            )
          }
        >
          {editable
            ? 'Put your header and footer in one layout, and use it in every workflow email.'
            : 'There is no layout here yet.'}
        </EmptyState>
      ) : (
        <div className={styles.list} data-tour="layouts-list">
          <TableToolbar
            search={
              <TableSearch
                label="Search layouts"
                value={text}
                loading={query.isFetching && query.isPlaceholderData}
                onValueChange={type}
              />
            }
          />
          <DataTable
            label="Layouts"
            noun="layouts"
            lines={2}
            loading={query.isPending}
            refreshing={query.isPlaceholderData}
            columns={columns}
            rows={rows}
            rowId={(row) => row.id}
            rowName={(row) => row.name}
            rowHref={(row) => `/layouts/${row.identifier}`}
            empty={
              query.error ? (
                <Failure error={query.error} what="Your layouts" onRetry={retry} />
              ) : (
                <NothingFound
                  text={search}
                  onClear={() => writeAddress('', { q: '', after: '' })}
                />
              )
            }
            footer={
              (after || query.data?.has_more) && (
                <CursorPages
                  noun="layouts"
                  after={after}
                  last={rows.at(-1)?.id}
                  hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
                  onTurn={(next) => writeAddress('', { after: next }, 'push')}
                />
              )
            }
          />
        </div>
      )}
      {creating && <CreateLayout onClose={() => setCreating(false)} />}
    </PageBody>
  );
}

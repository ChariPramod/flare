'use client';
import { RotateCcw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, useAction, useApi } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { TableNumber, TableTitle } from './ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from './ds/drawer';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import {
  ListTable,
  readPage,
  ServerPages,
  useArrivals,
  writeAddress,
  type ListColumn,
} from './sending-list';
import { PlainText, ProblemBanner, Quiet, ReadOnly, When, words } from './sending-parts';
import styles from './sending.module.css';

type Failure = {
  id: string;
  kind: string;
  status: string;
  error: string | null;
  attempts: number;
  created_at: string;
  redrivable: boolean;
};
const pageSize = 25;
const failureId = (failure: Failure) => `${failure.kind}/${failure.id}`;
const failureName = (failure: Failure) => `${failure.kind} · ${failure.id.slice(0, 8)}`;
const columns: ListColumn<Failure>[] = [
  {
    id: 'id',
    header: 'Operation',
    sortable: true,
    read: failureName,
    cell: (failure) => <TableTitle title={failureName(failure)} />,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 150,
    sortable: true,
    read: (failure) => failure.status,
    cell: (failure) => (
      <StatusPill tone={failure.status === 'ambiguous' ? 'amber' : 'red'}>
        {words(failure.status)}
      </StatusPill>
    ),
  },
  {
    id: 'error',
    header: 'Error',
    width: 340,
    cell: (failure) => <span title={failure.error ?? undefined}>{failure.error ?? '—'}</span>,
  },
  {
    id: 'attempts',
    header: 'Attempts',
    kind: 'number',
    sortable: true,
    read: (failure) => failure.attempts,
    cell: (failure) => <TableNumber value={failure.attempts} />,
  },
  {
    id: 'created_at',
    header: 'Created',
    width: 150,
    sortable: true,
    firstSort: 'descending',
    read: (failure) => Date.parse(failure.created_at),
    cell: (failure) => <When at={failure.created_at} />,
  },
];

export function DeadLettersPage({ writable }: { writable: boolean }) {
  const page = readPage(useSearchParams().get('page') ?? '');
  return <Failures key={page} page={page} writable={writable} />;
}

function Failures({ page, writable }: { page: number; writable: boolean }) {
  const query = useApi<{ data: Failure[] }>(`dead-letters?page=${page}&limit=${pageSize}`, 5000);
  const rows = query.data?.data;
  const arrived = useArrivals(rows, failureId);
  const [selected, setSelected] = useState<Failure>();
  const [open, setOpen] = useState(false);
  const redrive = useAction(
    `dead-letters/${selected?.kind}/${selected?.id}/redrive`,
    'POST',
    false,
    { successMessage: 'Operation queued again' },
  );
  const full = (rows?.length ?? 0) >= pageSize;
  const go = (next: number) => writeAddress('', { page: next > 1 ? String(next) : '' }, 'push');
  return (
    <PageBody>
      <PageHeader
        title="Dead letters"
        description="Inspect failed work and retry eligible operations with their original identity. Ambiguous acceptance requires investigation."
      />
      {!writable && (
        <ReadOnly>
          You can inspect every failed operation. Retrying one needs the editor, admin or owner
          role.
        </ReadOnly>
      )}
      <ListTable
        label="Dead letters"
        noun="operations"
        query={query}
        rows={rows}
        columns={columns}
        rowId={failureId}
        rowName={failureName}
        onRowOpen={(failure) => {
          redrive.reset();
          setSelected(failure);
          setOpen(true);
        }}
        arrived={arrived}
        searchLabel="Search this page…"
        searchText={(failure) =>
          `${failure.kind} ${failure.id} ${words(failure.status)} ${failure.error ?? ''}`
        }
        paged={false}
        empty={
          page > 1 ? (
            <EmptyState
              picture={<EmptyPicture name="search" />}
              title="This page is empty"
              action={
                <Button size="sm" variant="outline" onClick={() => go(1)}>
                  Go to the first page
                </Button>
              }
            >
              Older operations may have been retried since you opened it.
            </EmptyState>
          ) : (
            <EmptyState picture={<EmptyPicture name="events" />} title="Nothing has failed">
              Work that Flare gives up on is kept here, so you can fix the cause and retry it.
            </EmptyState>
          )
        }
        footer={
          (page > 1 || full) && (
            <ServerPages
              label="Dead letter pages"
              previous="Previous operations"
              next="Next operations"
              onPrevious={page > 1 && !query.isFetching ? () => go(page - 1) : undefined}
              onNext={full && !query.isFetching ? () => go(page + 1) : undefined}
            >
              Page {page} · Up to {pageSize} operations per page
            </ServerPages>
          )
        }
      />
      <Drawer open={open} onOpenChange={(next) => !redrive.isPending && setOpen(next)}>
        <DrawerContent>
          {selected && (
            <>
              <DrawerHeader
                title={failureName(selected)}
                description="Redrive is audited and keeps the original operation ID. Fix the underlying configuration before retrying."
                closeDisabled={redrive.isPending}
              />
              <DrawerBody>
                <div className={styles.fields}>
                  <KeyValueList>
                    <KeyValue label="Status">{words(selected.status)}</KeyValue>
                    <KeyValue label="Kind">{words(selected.kind)}</KeyValue>
                    <KeyValue label="Attempts" mono>
                      {selected.attempts}
                    </KeyValue>
                    <KeyValue label="Created">{date(selected.created_at)}</KeyValue>
                    <KeyValue label="Operation ID" mono copy={selected.id}>
                      {selected.id}
                    </KeyValue>
                  </KeyValueList>
                  <PlainText>{selected.error || 'No error was recorded.'}</PlainText>
                  <ProblemBanner title="The operation was not retried" error={redrive.error} />
                  {!selected.redrivable ? (
                    <Quiet>
                      Automatic redrive is unavailable. Review provider evidence, or use the
                      publication recovery controls for a publication failure.
                    </Quiet>
                  ) : (
                    !writable && (
                      <Quiet>Retrying this operation needs the editor, admin or owner role.</Quiet>
                    )
                  )}
                </div>
              </DrawerBody>
              {selected.redrivable && writable && (
                <DrawerFooter>
                  <Button
                    variant="primary"
                    leading={<RotateCcw size={16} aria-hidden="true" />}
                    loading={redrive.isPending}
                    onClick={() => redrive.mutate({}, { onSuccess: () => setOpen(false) })}
                  >
                    Redrive operation
                  </Button>
                </DrawerFooter>
              )}
            </>
          )}
        </DrawerContent>
      </Drawer>
    </PageBody>
  );
}

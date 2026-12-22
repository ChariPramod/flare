'use client';
import { RotateCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { isMissing, useApi } from '../lib/api';
import { CauseAdvice, CausesCard, useCauses, useRetry } from './dead-letters/causes';
import { explainCause, explainFailure, kindOf, type Failure } from './dead-letters/data';
import { FailureDrawer, failureName } from './dead-letters/failure';
import { StatusPill } from './ds/badge';
import { BulkAction } from './ds/bulk-bar';
import { TableNumber, TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { AppliedFilter, FilterChip, FilterChips } from './ds/filter-chip';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { toast } from './ds/toast';
import { useAddressItem } from './operations/address';
import { ServerTable } from './operations/server-table';
import { readPage, useSelection, writeAddress } from './sending-list';
import { message, ReadOnly, When } from './sending-parts';

const pageSize = 25;
const failureId = ({ kind, id }: Failure) => `${kind}/${id}`;
const change = (values: Record<string, string>, how?: 'push') =>
  writeAddress('', { ...values, page: '' }, how);

export function DeadLettersPage({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const kind = params.get('kind') ?? '';
  const chosen = params.get('cause') ?? '';
  const item = useAddressItem('item');
  const retry = useRetry();

  const search = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  if (kind) search.set('kind', kind);
  if (chosen) search.set('cause', chosen);
  const query = useApi<{ data: Failure[] }>(`dead-letters?${search}`, 10000, true);
  const causes = useCauses();
  const rows = query.data?.data;
  const [selection, select, unselect] = useSelection(search.toString());
  const all = causes.data?.data ?? [];
  const cause = all.find((one) => one.cause === chosen && one.kind === kind);
  const kinds = [...new Set(all.map((one) => one.kind))];
  const countOf = (name: string) =>
    all.reduce((sum, one) => sum + (!name || one.kind === name ? one.count : 0), 0);

  const again = (failures: Failure[]) =>
    void retry({ items: failures.map((failure) => ({ kind: failure.kind, id: failure.id })) })
      .then(unselect)
      .catch((error: unknown) => toast.error(message(error)));

  return (
    <PageBody>
      <PageHeader
        title="Dead letters"
        description="Work that Flare gave up on, grouped by what went wrong. Repair the cause, then try it again."
      />
      {!writable && (
        <ReadOnly>
          You can read every failure. Trying one again needs the editor, admin or owner role.
        </ReadOnly>
      )}
      {!chosen && all.length > 0 && !isMissing(causes.error) && (
        <CausesCard
          query={causes}
          onOpen={(next) => change({ kind: next.kind, cause: next.cause }, 'push')}
        />
      )}
      {cause && <CauseAdvice cause={cause} writable={writable} />}
      <ServerTable<Failure>
        tour="dead-letters-list"
        title={cause ? 'Failed for this reason' : 'Everything that failed'}
        query={query}
        rows={rows}
        page={page}
        pageSize={pageSize}
        rowId={failureId}
        rowName={failureName}
        onRowOpen={({ id }) => item.show(id)}
        noun="failures"
        lines={2}
        filtered={Boolean(kind || chosen)}
        onClear={() => change({ kind: '', cause: '' })}
        filters={
          chosen ? (
            <AppliedFilter
              name="Cause"
              operator="is"
              onRemove={() => change({ kind: '', cause: '' })}
            >
              {cause ? explainCause(cause).title : 'one that is gone'}
            </AppliedFilter>
          ) : (
            (kinds.length > 1 || kind) && (
              <FilterChips label="What failed">
                <FilterChip
                  selected={!kind}
                  count={countOf('')}
                  onSelectedChange={() => change({ kind: '' })}
                >
                  All
                </FilterChip>
                {[...new Set([...kinds, ...(kind ? [kind] : [])])].map((name) => (
                  <FilterChip
                    key={name}
                    selected={kind === name}
                    count={countOf(name)}
                    onSelectedChange={(on) => change({ kind: on ? name : '' })}
                  >
                    {kindOf(name).many}
                  </FilterChip>
                ))}
              </FilterChips>
            )
          )
        }
        selection={writable ? selection : undefined}
        onSelectionChange={select}
        bulkActions={
          writable && (
            <BulkAction
              icon={<RotateCw size={16} aria-hidden="true" />}
              onClick={() => again((rows ?? []).filter((row) => selection.ids.has(failureId(row))))}
            >
              Try again
            </BulkAction>
          )
        }
        empty={
          <EmptyState picture={<EmptyPicture name="events" />} title="Nothing has failed">
            Work that Flare gives up on is kept here, so you can repair the cause and try it again.
          </EmptyState>
        }
        columns={[
          {
            id: 'name',
            header: 'What failed',
            cell: (failure) => (
              <TableTitle
                title={failure.name || kindOf(failure.kind).name}
                detail={failure.name ? kindOf(failure.kind).name : failure.id.slice(0, 8)}
              />
            ),
          },
          {
            id: 'why',
            header: 'Why',
            width: 340,
            cell: (failure) => (
              <span title={failure.error ?? undefined}>{explainFailure(failure).title}</span>
            ),
          },
          {
            id: 'next',
            header: 'Next',
            kind: 'pill',
            width: 160,
            cell: ({ redrivable }) => (
              <StatusPill tone={redrivable ? 'amber' : 'neutral'}>
                {redrivable ? 'Can be tried again' : 'Final'}
              </StatusPill>
            ),
          },
          {
            id: 'attempts',
            header: 'Tries',
            kind: 'number',
            width: 72,
            cell: ({ attempts }) => <TableNumber value={attempts} />,
          },
          {
            id: 'created_at',
            header: 'Started',
            width: 144,
            cell: ({ created_at }) => <When at={created_at} />,
          },
        ]}
      />
      <FailureDrawer
        id={item.id}
        open={item.open}
        loaded={rows?.find(({ id }) => id === item.id)}
        writable={writable}
        onClose={item.close}
      />
    </PageBody>
  );
}

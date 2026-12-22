'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { FileUp, Plus, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, isMissing, useApi } from '../lib/api';
import { suppressionOrigin, suppressionReason, type Suppression } from '../lib/suppressions';
import { ApiRequestButton } from './api-request';
import { Badge } from './ds/badge';
import { BulkAction } from './ds/bulk-bar';
import { Button, IconButton } from './ds/button';
import { RowActions, TableTitle } from './ds/data-table';
import { Drawer, DrawerContent } from './ds/drawer';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { FilterChip, FilterChips } from './ds/filter-chip';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { emailProblem } from './ds/tags';
import { TextLink } from './ds/text-link';
import { ExportMenu } from './export-menu';
import { useAddressItem } from './operations/address';
import { ListTable, writeAddress, type CursorPage, type ListColumn } from './sending-list';
import { EngineMissing, Quiet, ReadOnly, When } from './sending-parts';
import { AddSuppressions, ImportSuppressions, RemoveSuppressions } from './suppression-dialogs';
import { SuppressionFace } from './suppression-drawer';
import styles from './sending.module.css';

const batch = 100;
const origins = [
  { id: 'bounce', name: 'Bounced' },
  { id: 'complaint', name: 'Marked as spam' },
  { id: 'manual', name: 'Added by hand' },
];

export function Suppressions({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const origin = suppressionOrigin(params.get('reason') ?? '');
  const typed = (params.get('q') ?? '').trim().toLowerCase();
  const [dialog, setDialog] = useState<'add' | 'import'>();
  const [removing, setRemoving] = useState<{ open: boolean; rows: Suppression[] }>({
    open: false,
    rows: [],
  });
  const [removed, setRemoved] = useState<() => void>();
  const item = useAddressItem('address');
  const summary = useApi<{ total: number; reasons: { reason: string; count: number }[] }>(
    'suppressions/summary',
  );
  const query = useInfiniteQuery({
    queryKey: ['api', 'platform/suppressions', origin],
    queryFn: ({ pageParam, signal }) =>
      api<CursorPage<Suppression>>(
        `platform/suppressions?${new URLSearchParams({
          limit: String(batch),
          ...(origin && { origin }),
          ...(pageParam && { after: pageParam }),
        })}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    initialPageParam: '',
    getNextPageParam: ({ has_more, data }) => (has_more ? data.at(-1)?.id : undefined),
    retry: false,
  });
  const loaded = query.data?.pages.flatMap(({ data }) => data);
  const whole = Boolean(typed) && !emailProblem(typed);
  const exact = useQuery({
    queryKey: ['api', 'platform/suppressions', 'one', typed],
    queryFn: ({ signal }) =>
      api<Suppression>(
        `platform/suppressions/${encodeURIComponent(typed)}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    enabled: whole && query.hasNextPage && !loaded?.some(({ email }) => email === typed),
    retry: false,
  }).data;
  const rows =
    loaded && exact && !loaded.some(({ id }) => id === exact.id) ? [...loaded, exact] : loaded;
  const count = (id: string) =>
    summary.data?.reasons.reduce(
      (sum, row) => (suppressionOrigin(row.reason) === id ? sum + row.count : sum),
      0,
    );
  const show = (next: string) => writeAddress('', { reason: next, page: '' });
  const remove = (chosen: Suppression[], done?: () => void) => {
    setRemoved(() => done);
    setRemoving({ open: true, rows: chosen });
  };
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
      width: 270,
      sortable: true,
      read: (row) => suppressionReason(row.reason).name,
      cell: (row) => {
        const { name, tone } = suppressionReason(row.reason);
        return (
          <span className={styles.tags}>
            <Badge tone={tone}>{name}</Badge>
            {row.protected && <Badge variant="outline">Protected</Badge>}
            {row.source_id && (
              <TextLink variant="quiet" href={`/emails/${row.source_id}`}>
                See the email
              </TextLink>
            )}
          </span>
        );
      },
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
                {!row.protected && (
                  <IconButton
                    label={`Remove suppression for ${row.email}`}
                    size="sm"
                    onClick={() => remove([row])}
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
        data-tour="suppressions-head"
        description="Addresses Flare never sends to, across every domain and environment in your organization."
        actions={
          writable
            ? [
                {
                  label: 'Import',
                  icon: <FileUp size={16} aria-hidden="true" />,
                  onSelect: () => setDialog('import'),
                },
              ]
            : []
        }
        primary={
          writable
            ? {
                label: 'Add addresses',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setDialog('add'),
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
      {isMissing(query.error) ? (
        <EngineMissing />
      ) : (
        <ListTable
          label="Suppressions"
          noun="addresses"
          query={query}
          rows={rows}
          columns={columns}
          rowId={(row) => row.id}
          rowName={(row) => row.email}
          onRowOpen={(row) => item.show(row.email)}
          tour="suppressions-list"
          firstSort={{ column: 'created_at', direction: 'descending' }}
          searchLabel="Search suppressions…"
          searchText={(row) => row.email}
          filtered={Boolean(origin)}
          onClearFilters={() => show('')}
          actions={
            <>
              <ApiRequestButton
                title="Read this list with the API"
                call={{ path: '/suppressions', query: { origin, limit: batch } }}
              />
              <ExportMenu
                path="platform/suppressions/export"
                params={origin ? { origin } : {}}
                file="suppressions"
                what={
                  origin
                    ? origins.find(({ id }) => id === origin)!.name
                    : 'Every suppressed address'
                }
              />
            </>
          }
          bulkActions={
            writable
              ? (chosen, clear) => {
                  const free = chosen.filter((row) => !row.protected);
                  return (
                    <BulkAction
                      icon={<Trash2 size={16} aria-hidden="true" />}
                      disabled={!free.length}
                      onClick={() => remove(free, clear)}
                    >
                      {free.length ? 'Remove' : 'Protected, cannot be removed'}
                    </BulkAction>
                  );
                }
              : undefined
          }
          filters={
            <FilterChips label="Reason" data-tour="suppressions-reasons">
              <FilterChip
                selected={!origin}
                count={summary.data?.total}
                onSelectedChange={() => show('')}
              >
                All
              </FilterChip>
              {origins.map(({ id, name }) => (
                <FilterChip
                  key={id}
                  selected={origin === id}
                  count={count(id)}
                  onSelectedChange={(selected) => show(selected ? id : '')}
                >
                  {name}
                </FilterChip>
              ))}
            </FilterChips>
          }
          empty={
            origin ? (
              <EmptyState
                kind="no-results"
                picture={<EmptyPicture name="search" />}
                title="Nobody here"
                action={
                  <Button size="sm" variant="outline" onClick={() => show('')}>
                    Show every address
                  </Button>
                }
              >
                No address is suppressed for this reason.
              </EmptyState>
            ) : (
              <EmptyState
                picture={<EmptyPicture name="contacts" />}
                title="No suppressed address"
                action={
                  writable && (
                    <Button size="sm" variant="outline" onClick={() => setDialog('add')}>
                      Add addresses
                    </Button>
                  )
                }
              >
                Flare adds an address here after a hard bounce or a spam complaint, and stops
                sending to it.
              </EmptyState>
            )
          }
        />
      )}
      {query.hasNextPage && (
        <div className={styles.older}>
          <Quiet>
            The latest {formatNumber(loaded?.length ?? 0)} addresses are loaded. To find an older
            one, search for the whole address.
          </Quiet>
          <Button
            size="sm"
            variant="outline"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Load older
          </Button>
        </div>
      )}
      {rows?.some((row) => row.protected) && (
        <Quiet>
          A protected address cannot be removed here. Ask your platform operator to review it.
        </Quiet>
      )}
      <Drawer open={item.open} onOpenChange={(open) => !open && item.close()}>
        <DrawerContent>
          {item.id && (
            <SuppressionFace
              key={item.id}
              address={item.id}
              writable={writable}
              onRemove={(row) => remove([row], item.close)}
            />
          )}
        </DrawerContent>
      </Drawer>
      <AddSuppressions open={dialog === 'add'} onClose={() => setDialog(undefined)} />
      <ImportSuppressions open={dialog === 'import'} onClose={() => setDialog(undefined)} />
      <RemoveSuppressions
        {...removing}
        onClose={() => setRemoving((now) => ({ ...now, open: false }))}
        onRemoved={() => removed?.()}
      />
    </PageBody>
  );
}

'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleX, Copy, Ellipsis, Eye, Pencil, Plus, Scale, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, useApi } from '../lib/api';
import { canCompare, compareHref } from '../lib/campaign-compare';
import {
  authorName,
  bulkTakes,
  byDate,
  campaignAudience,
  campaignConnections,
  campaignQuery,
  campaignSortAddress,
  campaignTabs,
  nextCampaigns,
  readCampaignSort,
  sortProblem,
  type CampaignLine,
  type CampaignPage,
} from '../lib/campaign-root';
import { connectedFilter } from '../lib/connections';
import { CancelCampaign, cancelledText, DeleteDraft } from './campaign-actions';
import { useCampaignBulk } from './campaign-bulk';
import { CampaignEmailView } from './campaign-email-view';
import styles from './campaign-list.module.css';
import { momentText, shortMoment, statusOf } from './campaign-model';
import { DeliveryNotice } from './campaign-report';
import { ConnectedFilters } from './connected-filters';
import { CursorPages } from './content-parts';
import { Badge, StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { BulkAction } from './ds/bulk-bar';
import { Button, IconButton } from './ds/button';
import {
  DataTable,
  RowActions,
  TableNumber,
  TableTitle,
  type TableColumn,
  type TableDensity,
} from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './ds/menu';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { toast } from './ds/toast';
import { TableSearch, TableToolbar, ViewMenu } from './ds/table-toolbar';
import popup from './ds/popup.module.css';
import { cursorSize, useSelection, useTyped, writeAddress } from './sending-list';
import { useColumns } from './table-columns';

const all = 'all';
const anyone = 'anyone';
const everyList = 'any';
const audienceName = ({ audience_id, audience }: CampaignLine) =>
  audience_id ? (audience.segment?.name ?? 'A deleted list') : 'All contacts';

function Percent({ rate }: { rate: number | null | undefined }) {
  const value = rate == null ? null : rate * 100;
  return <TableNumber value={value} decimals={value === 100 || value === 0 ? 0 : 1} unit="%" />;
}

const figures: TableColumn<CampaignLine>[] = [
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 116,
    cell: (row) => {
      const { label, tone, live } = statusOf(row);
      return (
        <StatusPill tone={tone} live={live}>
          {label}
        </StatusPill>
      );
    },
  },
  {
    id: 'date',
    header: 'Date',
    width: 132,
    sortable: true,
    firstSort: 'descending',
    cell: (row) => {
      const at = row.started_at ?? row.scheduled_at ?? row.updated_at;
      return (
        <time dateTime={at} className={styles.date}>
          {shortMoment(at)}
        </time>
      );
    },
  },
  {
    id: 'recipients',
    header: 'Recipients',
    kind: 'number',
    width: 116,
    sortable: true,
    cell: (row) => <TableNumber value={row.results?.recipients ?? null} />,
  },
  {
    id: 'delivered',
    header: 'Delivered',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: ({ results }) => <Percent rate={results?.delivery_rate} />,
  },
  {
    id: 'opened',
    header: 'Opened',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: ({ results }) => <Percent rate={results?.open_rate} />,
  },
  {
    id: 'clicked',
    header: 'Clicked',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: ({ results }) => <Percent rate={results?.click_rate} />,
  },
  {
    id: 'author',
    header: 'Written by',
    width: 148,
    cell: ({ created_by }) =>
      created_by ? (
        <span title={authorName(created_by)}>{authorName(created_by)}</span>
      ) : (
        <TableNumber value={null} />
      ),
  },
];

const stage = ({ started_at, status }: CampaignLine) => (started_at ? status : 'scheduled');
type Asked = { row: CampaignLine; action: 'view' | 'delete' | 'cancel' };

function CampaignMenu({
  row,
  writable,
  ask,
}: {
  row: CampaignLine;
  writable: boolean;
  ask: (action: Asked['action']) => void;
}) {
  const draft = row.status === 'draft';
  const stops = bulkTakes('cancel', row.status);
  const link = (icon: React.ReactNode, label: string, href: string) => (
    <MenuItem asChild>
      <Link href={href}>
        <span className={popup.icon}>{icon}</span>
        <span className={popup.text}>{label}</span>
      </Link>
    </MenuItem>
  );
  return (
    <RowActions>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={`More for ${row.name}`} size="xs">
            <Ellipsis size={16} aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem icon={<Eye />} onSelect={() => ask('view')}>
            View email
          </MenuItem>
          {writable && draft && link(<Pencil />, 'Edit draft', `/broadcasts/${row.id}?edit=1`)}
          {writable && link(<Copy />, 'Duplicate as draft', `/broadcasts/${row.id}?copy=1`)}
          {writable && (draft || stops) && <MenuSeparator />}
          {writable && draft && (
            <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => ask('delete')}>
              Delete draft
            </MenuItem>
          )}
          {writable && stops && (
            <MenuItem icon={<CircleX />} tone="danger" onSelect={() => ask('cancel')}>
              Cancel campaign
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
    </RowActions>
  );
}

function useCampaigns(params: URLSearchParams) {
  const client = useQueryClient();
  const sort = readCampaignSort(params);
  const request = campaignQuery(params, sort, cursorSize);
  const queryKey = ['api', `platform/broadcasts?${request}`];
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const read = (asked: string) =>
        api<CampaignPage>(`platform/broadcasts?${asked}`, 'GET', undefined, undefined, signal);
      try {
        return { ...(await read(request)), refused: '' };
      } catch (error) {
        const last = client.getQueryData<{ refused: string }>(queryKey);
        const slow = error instanceof ApiError && error.body.name === 'sort_unavailable';
        if (!slow || last?.refused === '') throw error;
        const plain = new URLSearchParams(params);
        plain.delete('after');
        const page = await read(campaignQuery(plain, byDate, cursorSize));
        return { ...page, refused: sortProblem(error.message) };
      }
    },
    refetchInterval: 10000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  return { query, request, sort };
}

export function CampaignList({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const chosen = campaignTabs.find(({ value }) => value === params.get('status'));
  const search = params.get('q') ?? '';
  const author = params.get('author') ?? '';
  const audience = campaignAudience(params);
  const connected = connectedFilter(params, campaignConnections);
  const { query, request, sort } = useCampaigns(params);
  const refused = query.isPlaceholderData ? '' : (query.data?.refused ?? '');
  const after = refused ? '' : (params.get('after') ?? '');
  const next = useApi<CampaignPage>(nextCampaigns(1), 30000).data?.data[0];
  const segments = useApi<{
    data: { id: string; name: string; contact_count: number }[];
  }>('platform/segments?limit=100');
  const team = useApi<{ id: string; name: string }[]>('team');
  const rows = query.data?.data ?? [];
  const change = (values: Record<string, string>) => writeAddress('', { ...values, after: '' });
  const [text, type] = useTyped(search, (q) => change({ q }));
  const [selection, select, unselect] = useSelection(request);
  const [density, setDensity] = useState<TableDensity>('comfortable');
  const { isShown, show } = useColumns('campaigns');
  const [asked, setAsked] = useState<Asked>();
  const [open, setOpen] = useState(false);
  const usual = (id: string) => id !== 'author';
  const bulk = useCampaignBulk(unselect);

  const columns: TableColumn<CampaignLine>[] = [
    {
      id: 'name',
      header: 'Campaign',
      sortable: true,
      cell: (row) => {
        const counts = row.results;
        const retry = row.waiting?.retry_at;
        const progress = retry
          ? `, goes on ${momentText(retry)}`
          : row.status === 'queued' && counts
            ? `, ${counts.sent.toLocaleString()} of ${counts.recipients.toLocaleString()} sent`
            : '';
        return (
          <TableTitle
            title={<span title={row.name}>{row.name}</span>}
            detail={`${audienceName(row)}${progress}`}
            badge={row.variants.length ? <Badge variant="outline">A/B test</Badge> : undefined}
          />
        );
      },
    },
    ...figures,
  ];
  const authors = new Map([
    ...(author ? [[author, 'An API key'] as const] : []),
    ...(team.data ?? []).map(({ id, name }) => [id, name] as const),
    ...rows.flatMap(({ created_by }) =>
      created_by ? [[created_by.id, authorName(created_by)] as const] : [],
    ),
  ]);
  const audiences = new Map<string, { name: string; count?: number }>([
    [all, { name: 'All contacts' }],
    ...rows.flatMap(({ audience: { segment } }) =>
      segment?.name ? [[segment.id, { name: segment.name }] as const] : [],
    ),
    ...(segments.data?.data ?? []).map(
      ({ id, name, contact_count }) => [id, { name, count: contact_count }] as const,
    ),
  ]);
  if (audience && !audiences.has(audience)) audiences.set(audience, { name: 'A deleted list' });
  const { statuses } = query.data ?? {};
  const total = chosen || query.isPlaceholderData ? undefined : query.data?.total;
  const picked = rows.filter(({ id }) => selection.ids.has(id));
  const takes = (action: 'cancel' | 'delete') =>
    picked.some(({ status }) => bulkTakes(action, status));
  const counted = rows.some(({ results }) => results?.sent);
  const uncounted = rows.some(({ status, results }) => status !== 'draft' && !results);
  const compared = picked.filter(canCompare);
  const filtered = Boolean(
    chosen || search || author || audience || after || Object.keys(connected).length,
  );
  const ask = (row: CampaignLine) => (action: Asked['action']) => {
    setAsked({ row, action });
    setOpen(true);
  };
  const dialog = (action: Asked['action']) => ({
    open: open && asked?.action === action,
    onOpenChange: setOpen,
    id: asked?.row.id ?? '',
    name: asked?.row.name ?? '',
  });

  const failure = (
    <Button
      variant="outline"
      size="sm"
      loading={query.isFetching}
      onClick={() => void query.refetch()}
    >
      Try again
    </Button>
  );
  return (
    <PageBody>
      <PageHeader
        data-tour="broadcasts-head"
        title="Campaigns"
        description={`Everything you wrote, planned and sent.${
          next?.scheduled_at ? ` The next one goes out ${momentText(next.scheduled_at)}.` : ''
        }`}
        primary={
          writable
            ? {
                label: 'New campaign',
                icon: <Plus size={16} aria-hidden="true" />,
                href: '/broadcasts?create=1',
              }
            : undefined
        }
      />
      <DeliveryNotice />
      {query.error && rows.length > 0 && (
        <Banner tone="red" action={failure}>
          The list could not be refreshed. {query.error.message}
        </Banner>
      )}
      {refused && (
        <Banner tone="amber" title="Sorted by date for now" action={failure}>
          {refused}
        </Banner>
      )}
      {query.isSuccess && !query.isPlaceholderData && !rows.length && !filtered ? (
        <EmptyState
          className={styles.first}
          headingLevel={2}
          picture={<EmptyPicture name="campaigns" />}
          title="Send your first campaign"
          action={
            writable && (
              <Button
                variant="primary"
                href="/broadcasts?create=1"
                leading={<Plus size={16} aria-hidden="true" />}
              >
                Write a campaign
              </Button>
            )
          }
        >
          {writable
            ? 'Choose who gets it, write the email, then send it now or later. Nothing goes out until you confirm.'
            : 'Campaigns show up here as soon as someone on your team writes one.'}
        </EmptyState>
      ) : (
        <div className={styles.list} data-tour="broadcasts-list">
          <div className={styles.statuses} data-tour="broadcasts-status">
            <Segmented
              label="Status"
              value={chosen?.value ?? all}
              onValueChange={(status) => change({ status: status === all ? '' : status })}
            >
              <Segment value={all} count={total ?? undefined}>
                All
              </Segment>
              {campaignTabs.map(({ value, label, status }) => (
                <Segment key={value} value={value} count={statuses?.[status]}>
                  {label}
                </Segment>
              ))}
            </Segmented>
          </div>
          <DataTable
            label="Campaigns"
            noun="campaigns"
            lines={2}
            density={density}
            loading={query.isPending}
            refreshing={query.isPlaceholderData}
            columns={[
              ...columns.filter(({ id }) => id === 'name' || isShown(id, usual(id))),
              {
                id: 'actions',
                header: 'Actions',
                kind: 'actions',
                width: 56,
                cell: (row) => <CampaignMenu row={row} writable={writable} ask={ask(row)} />,
              },
            ]}
            rows={rows}
            rowId={(row) => row.id}
            rowName={(row) => row.name}
            rowHref={(row) => `/broadcasts/${row.id}`}
            sort={refused ? byDate : sort}
            onSortChange={(to) => change(campaignSortAddress(to))}
            selection={selection}
            onSelectionChange={select}
            bulkActions={
              <>
                {compared.length > 0 && (
                  <BulkAction
                    icon={<Scale aria-hidden="true" />}
                    onClick={() => router.push(compareHref(compared.map(({ id }) => id)))}
                  >
                    Compare
                  </BulkAction>
                )}
                {writable && (
                  <BulkAction
                    icon={<Copy aria-hidden="true" />}
                    onClick={() => bulk.start('duplicate', picked)}
                  >
                    Duplicate
                  </BulkAction>
                )}
                {writable && takes('cancel') && (
                  <BulkAction
                    icon={<CircleX aria-hidden="true" />}
                    onClick={() => bulk.start('cancel', picked)}
                  >
                    Cancel
                  </BulkAction>
                )}
                {writable && takes('delete') && (
                  <BulkAction
                    icon={<Trash2 aria-hidden="true" />}
                    onClick={() => bulk.start('delete', picked)}
                  >
                    Delete drafts
                  </BulkAction>
                )}
              </>
            }
            toolbar={
              <TableToolbar
                search={
                  <TableSearch
                    label="Search campaigns"
                    value={text}
                    loading={query.isPlaceholderData}
                    onValueChange={type}
                  />
                }
                view={
                  <ViewMenu
                    columns={figures.map(({ id, header }) => ({
                      id,
                      label: header,
                      shown: isShown(id, usual(id)),
                    }))}
                    onColumnChange={show}
                    density={density}
                    onDensityChange={setDensity}
                  />
                }
              >
                <Select
                  size="sm"
                  tone="surface"
                  aria-label="Audience"
                  className={styles.choice}
                  value={audience || everyList}
                  onValueChange={(to) =>
                    change({ audience: to === everyList ? '' : to, segment_id: '', list_id: '' })
                  }
                >
                  <SelectItem value={everyList}>Any audience</SelectItem>
                  {[...audiences].map(([id, { name, count }]) => (
                    <SelectItem key={id} value={id} hint={count?.toLocaleString()}>
                      {name}
                    </SelectItem>
                  ))}
                </Select>
                <Select
                  size="sm"
                  tone="surface"
                  aria-label="Written by"
                  className={styles.choice}
                  value={author || anyone}
                  onValueChange={(next) => change({ author: next === anyone ? '' : next })}
                >
                  <SelectItem value={anyone}>Written by anyone</SelectItem>
                  {[...authors].map(([id, name]) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </Select>
                <ConnectedFilters filter={connected} onRemove={(key) => change({ [key]: '' })} />
              </TableToolbar>
            }
            footer={
              (after || query.data?.has_more) && (
                <CursorPages
                  noun="campaigns"
                  after={after}
                  last={rows.at(-1)?.id}
                  hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
                  onTurn={(to) =>
                    writeAddress(
                      '',
                      { after: to, ...(refused && campaignSortAddress(byDate)) },
                      'push',
                    )
                  }
                />
              )
            }
            empty={
              query.error ? (
                <EmptyState
                  kind="failure"
                  title="Your campaigns could not be loaded"
                  action={failure}
                >
                  {query.error.message}
                </EmptyState>
              ) : (
                <EmptyState
                  kind="no-results"
                  title={search ? `Nothing matches “${search}”` : undefined}
                  action={
                    <Button
                      variant="outline"
                      onClick={() => {
                        type('');
                        change({
                          status: '',
                          q: '',
                          author: '',
                          audience: '',
                          segment_id: '',
                          list_id: '',
                          ...Object.fromEntries(campaignConnections.map((key) => [key, ''])),
                        });
                      }}
                    >
                      Show every campaign
                    </Button>
                  }
                >
                  The search covers names and subjects. Check the spelling, or take a filter away.
                </EmptyState>
              )
            }
          />
          {(counted || uncounted) && (
            <p className={styles.note}>
              {counted && 'Opens are an estimate: some mail apps hide or invent them. '}
              {uncounted &&
                'Counting took too long, so some numbers are missing. Open a campaign to see its results.'}
            </p>
          )}
        </div>
      )}
      <DeleteDraft
        {...dialog('delete')}
        onDone={async () => {
          toast.success(`“${asked!.row.name}” was deleted.`);
        }}
      />
      <CancelCampaign
        {...dialog('cancel')}
        status={asked ? stage(asked.row) : ''}
        onDone={async () => {
          toast.success(cancelledText(asked!.row.name, stage(asked!.row)));
        }}
      />
      {bulk.dialog}
      {open && asked?.action === 'view' && (
        <CampaignEmailView campaign={asked.row} close={() => setOpen(false)} />
      )}
    </PageBody>
  );
}

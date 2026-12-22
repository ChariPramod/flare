'use client';

import {
  Copy,
  Ellipsis,
  Eye,
  MousePointerClick,
  Pencil,
  Plus,
  Send,
  Trash2,
  CircleX,
  UserRound,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/api';
import { bulkTakes, withRoot, type RootLine } from '../lib/campaign-root';
import { useAbTests } from './campaign-ab';
import { CancelCampaign, cancelledText, DeleteDraft } from './campaign-actions';
import { useCampaignBulk } from './campaign-bulk';
import { CampaignEmailView } from './campaign-email-view';
import { pageSizes, readAddress, writeAddress, type ListAddress } from './campaign-list-address';
import styles from './campaign-list.module.css';
import {
  momentText,
  shortMoment,
  statusOf,
  useAudienceNames,
  type Campaign,
} from './campaign-model';
import { DeliveryNotice } from './campaign-report';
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
import { Filters, type Filter, type FilterField } from './ds/filters';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './ds/menu';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { Segment, Segmented } from './ds/segmented';
import {
  noSelection,
  pageCountOf,
  selectedCount,
  sortRows,
  type SortValue,
} from './ds/table-logic';
import { toast } from './ds/toast';
import { TableSearch, TableToolbar, ViewMenu } from './ds/table-toolbar';
import popup from './ds/popup.module.css';
import { useColumns } from './table-columns';

const most = 100;
const usualStatuses = ['Draft', 'Scheduled', 'Sending', 'Sent'];
const otherStatuses = ['Waiting', 'Cancelled', 'Failed'];
const share = (row: Campaign, key: 'delivered' | 'opened' | 'clicked') => {
  const whole = key === 'delivered' ? row.results?.sent : row.results?.delivered;
  return whole ? Math.min(100, (row.results![key] / whole) * 100) : null;
};
const dateOf = (row: Campaign) =>
  row.started_at ?? row.scheduled_at ?? row.updated_at ?? row.created_at ?? null;
const audienceOf = (row: Campaign) => row.list_id ?? row.segment_id ?? 'all';
const amount = [
  { value: 'over', label: 'over' },
  { value: 'under', label: 'under' },
];

function Percent({ value }: { value: number | null }) {
  return <TableNumber value={value} decimals={value === 100 || value === 0 ? 0 : 1} unit="%" />;
}

type Column = TableColumn<Campaign> & { read?: (row: Campaign) => SortValue };
const figures: Column[] = [
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 116,
    sortable: true,
    read: (row) => statusOf(row).label,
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
    read: (row) => (dateOf(row) ? Date.parse(dateOf(row)!) : null),
    cell: (row) => {
      const at = dateOf(row);
      return at ? (
        <time dateTime={at} className={styles.date}>
          {shortMoment(at)}
        </time>
      ) : (
        <TableNumber value={null} />
      );
    },
  },
  {
    id: 'recipients',
    header: 'Recipients',
    kind: 'number',
    width: 116,
    sortable: true,
    read: (row) => row.results?.recipients,
    cell: (row) => <TableNumber value={row.results?.recipients ?? null} />,
  },
  ...(['delivered', 'opened', 'clicked'] as const).map((key): Column => ({
    id: key,
    header: { delivered: 'Delivered', opened: 'Opened', clicked: 'Clicked' }[key],
    kind: 'number',
    width: 104,
    sortable: true,
    read: (row) => share(row, key),
    cell: (row) => <Percent value={share(row, key)} />,
  })),
  {
    id: 'author',
    header: 'Written by',
    width: 148,
    sortable: true,
    read: (row) => row.author?.name,
    cell: (row) =>
      row.author ? (
        <span title={row.author.name}>{row.author.name}</span>
      ) : (
        <TableNumber value={null} />
      ),
  },
];

const older = (line: RootLine, status: string): Campaign => ({
  id: line.id,
  name: line.name,
  status,
  created_at: line.created_at,
  scheduled_at: line.scheduled_at,
  started_at: line.sent_at,
  segment_id: line.audience.segment?.id ?? null,
  topic_id: null,
  sender: '',
  template_id: '',
  template_version: 0,
  rate_per_second: 0,
  error: line.waiting?.message ?? null,
  stats: { recipients: [], messages: [], events: [] },
});

function passes(row: Campaign, { field, operator, values }: Filter) {
  if (!values.length) return true;
  if (field === 'audience') return values.includes(audienceOf(row)) === (operator === 'is');
  if (field === 'author') return values.includes(row.author?.id ?? '') === (operator === 'is');
  const value = share(row, field as 'opened' | 'clicked');
  const limit = Number(values[0]);
  if (value === null || Number.isNaN(limit)) return false;
  return operator === 'over' ? value > limit : value < limit;
}

function useSearchText(search: string, write: (text: string) => void) {
  const [text, setText] = useState(search);
  const [seen, setSeen] = useState(search);
  const [written, setWritten] = useState(search);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (search !== seen) {
    setSeen(search);
    if (search !== written) {
      setWritten(search);
      setText(search);
    }
  }
  const type = (next: string) => {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setWritten(next.trim());
      write(next);
    }, 250);
  };
  return [text, type] as const;
}

type Asked = { row: Campaign; action: 'view' | 'delete' | 'cancel' };

function CampaignMenu({
  row,
  writable,
  removable,
  ask,
}: {
  row: Campaign;
  writable: boolean;
  removable: boolean;
  ask: (action: Asked['action']) => void;
}) {
  const draft = row.status === 'draft';
  const stops = ['scheduled', 'sending'].includes(row.status);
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
          {row.template_id && (
            <MenuItem icon={<Eye />} onSelect={() => ask('view')}>
              View email
            </MenuItem>
          )}
          {writable && draft && link(<Pencil />, 'Edit draft', `/broadcasts/${row.id}?edit=1`)}
          {writable && link(<Copy />, 'Duplicate as draft', `/broadcasts/${row.id}?copy=1`)}
          {writable && ((draft && removable) || stops) && <MenuSeparator />}
          {writable && draft && removable && (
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

const segmentName = (status: string) => (status === 'Draft' ? 'Drafts' : status);

export function CampaignList({ writable }: { writable: boolean }) {
  const query = useApi<Campaign[]>('broadcasts', 10000);
  const lines = useApi<{ data: RootLine[]; has_more: boolean }>(
    `platform/broadcasts?limit=${most}`,
    10000,
  );
  const nameOf = useAudienceNames();
  const audienceName = (row: Campaign) => row.audience ?? nameOf(row);
  const removable = useAbTests() === true;
  const params = useSearchParams();
  const [density, setDensity] = useState<TableDensity>('comfortable');
  const { isShown, show } = useColumns('campaigns');
  const [selection, setSelection] = useState(noSelection);
  const [asked, setAsked] = useState<Asked>();
  const [open, setOpen] = useState(false);
  const searched = (params.get('q') ?? '').trim();
  const beyond = Boolean(lines.data?.has_more);
  const wider = useApi<{ data: RootLine[] }>(
    beyond && searched
      ? `platform/broadcasts?${new URLSearchParams({ limit: String(most), q: searched })}`
      : `platform/broadcasts?limit=${most}`,
    undefined,
    true,
  );
  const campaigns: Campaign[] = query.data
    ? withRoot(query.data, [...(lines.data?.data ?? []), ...(wider.data?.data ?? [])], older)
    : [];
  const usual = (id: string) => id !== 'author';
  const bulk = useCampaignBulk(() => setSelection(noSelection));

  const columns: Column[] = [
    {
      id: 'name',
      header: 'Campaign',
      sortable: true,
      read: (row) => row.name,
      cell: (row) => {
        const name = audienceName(row);
        const counts = row.results;
        const retry = row.waiting?.retry_at;
        const progress = retry
          ? `, goes on ${momentText(retry)}`
          : row.status === 'sending' && counts
            ? `, ${counts.sent.toLocaleString()} of ${counts.recipients.toLocaleString()} sent`
            : '';
        return (
          <TableTitle
            title={<span title={row.name}>{row.name}</span>}
            detail={name && `${name}${progress}`}
            badge={row.variants?.length ? <Badge variant="outline">A/B test</Badge> : undefined}
          />
        );
      },
    },
    ...figures,
  ];
  const fields: FilterField[] = [
    {
      id: 'audience',
      label: 'Audience',
      icon: <Users />,
      options: [...new Map(campaigns.map((row) => [audienceOf(row), row])).entries()]
        .map(([value, row]) => ({ value, label: audienceName(row) ?? '…' }))
        .toSorted((one, other) => one.label.localeCompare(other.label)),
    },
    {
      id: 'author',
      label: 'Written by',
      icon: <UserRound />,
      options: [
        ...new Map(
          campaigns.flatMap(({ author }) => (author ? [[author.id, author.name]] : [])),
        ).entries(),
      ]
        .map(([value, label]) => ({ value, label }))
        .toSorted((one, other) => one.label.localeCompare(other.label)),
    },
    {
      id: 'opened',
      label: 'Opened',
      icon: <Send />,
      operators: amount,
      unit: '%',
      inputMode: 'decimal',
    },
    {
      id: 'clicked',
      label: 'Clicked',
      icon: <MousePointerClick />,
      operators: amount,
      unit: '%',
      inputMode: 'decimal',
    },
  ];
  const address = readAddress(
    params,
    fields,
    columns.map(({ id }) => id),
  );
  const go = (change: Partial<ListAddress>, replace = false) => {
    const url = writeAddress(location.href, change);
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  };
  const [text, type] = useSearchText(address.search, (search) => go({ search }, true));

  const words = text.trim().toLowerCase();
  const narrowed = campaigns.filter(
    (row) =>
      `${row.name} ${row.subject ?? ''} ${audienceName(row) ?? ''}`.toLowerCase().includes(words) &&
      address.filters.every((filter) => passes(row, filter)),
  );
  const labels = narrowed.map((row) => statusOf(row).label);
  const countOf = (status: string) => labels.filter((label) => label === status).length;
  const status = address.status.toLowerCase();
  const isStatus = (label: string) => segmentName(label).toLowerCase() === status;
  const segments = [
    ...usualStatuses,
    ...otherStatuses.filter(
      (label) => isStatus(label) || campaigns.some((row) => statusOf(row).label === label),
    ),
  ];
  const known = segments.some(isStatus);
  const found = known ? narrowed.filter((row) => isStatus(statusOf(row).label)) : narrowed;
  const read = columns.find(({ id }) => id === address.sort.column)!.read!;
  const page = Math.min(address.page, pageCountOf(found.length, address.pageSize));
  const rows = sortRows(found, address.sort.direction, read).slice(
    (page - 1) * address.pageSize,
    page * address.pageSize,
  );
  const chosen = selection.all ? found : found.filter(({ id }) => selection.ids.has(id));
  const takes = (action: 'cancel' | 'delete') =>
    chosen.some(({ status }) => bulkTakes(action, status));
  const next = campaigns
    .filter((row) => row.status === 'scheduled' && row.scheduled_at)
    .toSorted((one, other) => Date.parse(one.scheduled_at!) - Date.parse(other.scheduled_at!))[0];
  const uncounted = campaigns.some((row) => row.status !== 'draft' && !row.results);
  const counted = campaigns.some((row) => row.results?.sent);
  const ask = (row: Campaign) => (action: Asked['action']) => {
    setAsked({ row, action });
    setOpen(true);
  };
  const dialog = (action: Asked['action']) => ({
    open: open && asked?.action === action,
    onOpenChange: setOpen,
    id: asked?.row.id ?? '',
    name: asked?.row.name ?? '',
  });

  const failure = query.error && (
    <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
      Try again
    </Button>
  );
  return (
    <PageBody>
      <PageHeader
        title="Campaigns"
        description={`Everything you wrote, planned and sent.${
          next ? ` The next one goes out ${momentText(next.scheduled_at!)}.` : ''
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
      {query.error && query.data && (
        <Banner tone="red" action={failure}>
          The list could not be refreshed. {query.error.message}
        </Banner>
      )}
      {query.data?.length === 0 ? (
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
        <div className={styles.list}>
          <div className={styles.statuses}>
            <Segmented
              label="Status"
              value={known ? status : 'all'}
              onValueChange={(value) => go({ status: value })}
            >
              <Segment value="all" count={query.data && narrowed.length}>
                All
              </Segment>
              {segments.map((label) => (
                <Segment
                  key={label}
                  value={segmentName(label).toLowerCase()}
                  count={query.data && countOf(label)}
                >
                  {segmentName(label)}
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
            columns={[
              ...columns.filter(({ id }) => id === 'name' || isShown(id, usual(id))),
              {
                id: 'actions',
                header: 'Actions',
                kind: 'actions',
                width: 56,
                cell: (row) => (
                  <CampaignMenu
                    row={row}
                    writable={writable}
                    removable={removable}
                    ask={ask(row)}
                  />
                ),
              },
            ]}
            rows={rows}
            rowId={(row) => row.id}
            rowName={(row) => row.name}
            rowHref={(row) => `/broadcasts/${row.id}`}
            total={found.length}
            sort={address.sort}
            onSortChange={(sort) => go({ sort })}
            selection={
              writable ? { ...selection, ids: new Set(chosen.map(({ id }) => id)) } : undefined
            }
            onSelectionChange={setSelection}
            bulkActions={
              <>
                <BulkAction
                  icon={<Copy aria-hidden="true" />}
                  onClick={() => bulk.start('duplicate', chosen)}
                >
                  Duplicate
                </BulkAction>
                {takes('cancel') && (
                  <BulkAction
                    icon={<CircleX aria-hidden="true" />}
                    onClick={() => bulk.start('cancel', chosen)}
                  >
                    Cancel
                  </BulkAction>
                )}
                {takes('delete') && (
                  <BulkAction
                    icon={<Trash2 aria-hidden="true" />}
                    onClick={() => bulk.start('delete', chosen)}
                  >
                    Delete drafts
                  </BulkAction>
                )}
              </>
            }
            toolbar={
              <TableToolbar
                search={<TableSearch label="Search campaigns" value={text} onValueChange={type} />}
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
                <Filters
                  fields={fields}
                  value={address.filters}
                  onValueChange={(filters) => go({ filters })}
                />
              </TableToolbar>
            }
            footer={
              query.data && (
                <Pagination
                  page={page}
                  total={found.length}
                  pageSize={address.pageSize}
                  pageSizes={pageSizes}
                  selected={selectedCount(selection, found.length)}
                  onPageChange={(value) => go({ page: value })}
                  onPageSizeChange={(pageSize) => go({ pageSize })}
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
                  title={text.trim() ? `Nothing matches “${text.trim()}”` : undefined}
                  action={
                    <Button
                      variant="outline"
                      onClick={() => {
                        type('');
                        go({ status: 'all', search: '', filters: [] });
                      }}
                    >
                      Show every campaign
                    </Button>
                  }
                >
                  Check the spelling, or take a filter away.
                </EmptyState>
              )
            }
          />
          {(counted || uncounted || campaigns.length >= most) && (
            <p className={styles.note}>
              {counted && 'Opens are an estimate: some mail apps hide or invent them. '}
              {uncounted &&
                'Numbers are shown for your latest campaigns. Open an older one to see its results. '}
              {campaigns.length >= most &&
                `This list holds your latest ${most} campaigns.${beyond ? ' Search finds older ones too.' : ''}`}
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
        status={asked?.row.status ?? ''}
        onDone={async () => {
          toast.success(cancelledText(asked!.row.name, asked!.row.status));
        }}
      />
      {bulk.dialog}
      {open && asked?.action === 'view' && (
        <CampaignEmailView campaign={asked.row} close={() => setOpen(false)} />
      )}
    </PageBody>
  );
}

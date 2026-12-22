'use client';

import {
  Ban,
  CircleDot,
  Copy,
  Download,
  Ellipsis,
  ListMinus,
  ListPlus,
  Plus,
  Send,
  Tags,
  Trash2,
  Upload,
  UserRound,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { date, useApi } from '../lib/api';
import type { ContactSummary } from '../lib/campaign-home';
import {
  contactAddress,
  contactName,
  contactQuery,
  filterQuery,
  firstPlace,
  matching,
  readFilters,
  readPlace,
  readSort,
  sourceLabel,
  sourceText,
  statusLabels,
  type ContactFilters,
  type ContactLine,
  type ContactPlace,
  type ContactRow,
  type ContactSort,
  type ContactStatus,
} from '../lib/contacts';
import { downloadFrom } from '../lib/download';
import {
  AudienceHeader,
  day,
  messageOf,
  people,
  RetryBanner,
  useAudienceReload,
} from './audience-parts';
import { AddContact } from './contact-add';
import { useContactBulk, type BulkAsk } from './contact-bulk';
import { ContactImport, type ContactList } from './contact-import';
import { ImportNotice } from './contact-import-run';
import { ContactsAside } from './contacts-aside';
import styles from './contacts.module.css';
import { showCustomValue, type CustomFieldRow } from './custom-fields';
import { Avatar } from './ds/avatar';
import { StatusPill } from './ds/badge';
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
  type TableSelection,
} from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Filters, type Filter, type FilterField } from './ds/filters';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from './ds/menu';
import { PageColumns } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { noSelection, selectedCount } from './ds/table-logic';
import { TableSearch, TableToolbar, ViewMenu } from './ds/table-toolbar';
import { toast } from './ds/toast';
import { SegmentBuilder } from './segment-builder';
import { useColumns } from './table-columns';

const pageSize = 25;
const shownSegments = 4;
const everyone = 'everyone';
const pillTones = { subscribed: 'sage', unsubscribed: 'neutral', blocked: 'red' } as const;

export function ContactBadge({ status, className }: { status: ContactStatus; className?: string }) {
  return (
    <StatusPill tone={pillTones[status]} className={className}>
      {statusLabels[status]}
    </StatusPill>
  );
}

function ListsCell({ segments }: { segments: ContactLine['segments'] }) {
  if (!segments.length)
    return (
      <span className={styles.none}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">No list</span>
      </span>
    );
  const names = segments.map(({ name }) => name).join(', ');
  return (
    <span className={styles.lists} title={names}>
      <span aria-hidden="true">{segments[0]!.name}</span>
      {segments.length > 1 && <b aria-hidden="true">+{segments.length - 1}</b>}
      <span className="visually-hidden">{names}</span>
    </span>
  );
}

function DayCell({ value, none }: { value: string | null; none: string }) {
  if (!value)
    return (
      <span className={styles.none}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{none}</span>
      </span>
    );
  return (
    <time dateTime={value} title={date(value)} className={styles.day}>
      {day(value)}
    </time>
  );
}

function CustomCell({ id, name }: { id: string; name: string }) {
  const { data, isPending } = useApi<ContactRow>(`contacts/${id}`);
  if (isPending) return <Skeleton shape="text" width={56} />;
  return showCustomValue(data?.properties[name]);
}

function SegmentPill({ id, name }: { id: string; name: string }) {
  const { data } = useApi<{ total: number }>(`contacts?limit=1&page=1&segment_id=${id}`);
  return (
    <Segment value={id} count={data?.total} className={styles.pill}>
      {name}
    </Segment>
  );
}

function SegmentRow({
  total,
  segments,
  chosen,
  writable,
  onChoose,
  onCreate,
}: {
  total?: number;
  segments: { id: string; name: string }[];
  chosen: string;
  writable: boolean;
  onChoose: (id: string) => void;
  onCreate: () => void;
}) {
  const first = segments.slice(0, shownSegments);
  const extra = segments.find(({ id }) => id === chosen && !first.some((item) => item.id === id));
  const pills = extra ? [...first, extra] : first;
  const hidden = segments.filter(({ id }) => !pills.some((item) => item.id === id));
  return (
    <div className={styles.segments}>
      {pills.length > 0 && (
        <div className={styles.pills}>
          <Segmented
            label="Segments"
            value={chosen || everyone}
            onValueChange={(id) => onChoose(id === everyone ? '' : id)}
            className={styles.track}
          >
            <Segment value={everyone} count={total} className={styles.pill}>
              Everyone
            </Segment>
            {pills.map((segment) => (
              <SegmentPill key={segment.id} {...segment} />
            ))}
          </Segmented>
        </div>
      )}
      {hidden.length > 0 && (
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="sm">
              {hidden.length} more
            </Button>
          </MenuTrigger>
          <MenuContent className={styles.longMenu}>
            {hidden.map(({ id, name }) => (
              <MenuItem key={id} onSelect={() => onChoose(id)}>
                {name}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      {writable && (
        <Button variant="ghost" size="sm" leading={<Plus aria-hidden="true" />} onClick={onCreate}>
          New segment
        </Button>
      )}
    </div>
  );
}

type Chosen = { status: string; list_id: string };
const chipOf = (field: string, value: string): Filter => ({
  id: `${field}-1`,
  field,
  operator: 'is',
  values: value ? [value] : [],
});
const chipsFrom = ({ status, list_id }: Chosen) => [
  ...(status ? [chipOf('status', status)] : []),
  ...(list_id ? [chipOf('list', list_id)] : []),
];
const chosenFrom = (chips: Filter[]): Chosen => ({
  status: chips.find(({ field }) => field === 'status')?.values[0] ?? '',
  list_id: chips.find(({ field }) => field === 'list')?.values[0] ?? '',
});

function ContactFilterChips({
  status,
  list_id,
  lists,
  onChange,
}: Chosen & { lists: ContactList[]; onChange: (next: Chosen) => void }) {
  const [chips, setChips] = useState(() => chipsFrom({ status, list_id }));
  const [turn, setTurn] = useState(0);
  const current = useRef(chips);
  useEffect(() => {
    const mine = chosenFrom(current.current);
    if (mine.status === status && mine.list_id === list_id) return;
    current.current = chipsFrom({ status, list_id });
    setChips(current.current);
    setTurn((now) => now + 1);
  }, [status, list_id]);
  const only = [{ value: 'is', label: 'is' }];
  const fields: FilterField[] = [
    {
      id: 'status',
      label: 'Status',
      icon: <CircleDot size={14} aria-hidden="true" />,
      operators: only,
      options: Object.entries(statusLabels).map(([value, label]) => ({ value, label })),
    },
    {
      id: 'list',
      label: 'List',
      icon: <Tags size={14} aria-hidden="true" />,
      operators: only,
      options: lists.map(({ id, name }) => ({ value: id, label: name })),
    },
  ];
  return (
    <Filters
      key={turn}
      fields={fields}
      value={chips}
      onValueChange={(next) => {
        const kept = next
          .filter((chip, index) => !next.slice(index + 1).some(({ field }) => field === chip.field))
          .map((chip) => ({ ...chip, values: chip.values.slice(-1) }));
        current.current = kept;
        setChips(kept);
        onChange(chosenFrom(kept));
      }}
    />
  );
}

export function Contacts({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const filters = readFilters(params.toString());
  const filtered = filterQuery(filters);
  const sort = readSort(params.toString());
  const place = readPlace(params.toString());
  const { page } = place;
  const order = `${sort.column} ${sort.direction}`;
  const [search, setSearch] = useState(filters.q);
  const searched = useRef(filters.q);
  const [selection, setSelection] = useState<TableSelection>(noSelection);
  const [density, setDensity] = useState<TableDensity>('comfortable');
  const { isShown, show } = useColumns('contacts');
  const [exporting, setExporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [segmenting, setSegmenting] = useState(false);
  const [notice, setNotice] = useState('');
  const bulk = useContactBulk(() => setSelection(noSelection));
  const reload = useAudienceReload();

  const query = useApi<{ data: ContactLine[]; has_more: boolean }>(
    `platform/contacts?limit=${pageSize}&${contactQuery(filters, sort, place)}`,
    undefined,
    true,
  );
  const counted = useApi<{ total: number }>(
    `contacts?limit=1&page=1${filtered ? `&${filtered}` : ''}`,
    undefined,
    true,
  );
  const blocked = useApi<{ data: ContactLine[] }>(
    `platform/contacts?limit=${pageSize}&${contactQuery({ ...filters, status: 'blocked' }, sort, place)}`,
  );
  const summary = useApi<ContactSummary>('contacts/summary');
  const segments = useApi<{ id: string; name: string }[]>('audience-segments');
  const lists = useApi<ContactList[]>('contact-lists');
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const rows = query.data?.data ?? [];
  const total = Math.max(counted.data?.total ?? 0, (page - 1) * pageSize + rows.length);
  const blockedIds = blocked.data && new Set(blocked.data.data.map(({ id }) => id));
  const list = lists.data?.find((item) => item.id === filters.list_id);
  const nobody =
    !filtered && page === 1 && query.isSuccess && !query.isPlaceholderData && !rows.length;

  const write = (next: ContactFilters, nextSort: ContactSort, nextPlace = firstPlace) => {
    const text = contactAddress(next, nextSort, nextPlace);
    history.replaceState(null, '', `${location.pathname}${text ? `?${text}` : ''}`);
  };
  const change = (next: Partial<ContactFilters>) =>
    write({ ...readFilters(location.search), ...next }, readSort(location.search));
  const goTo = (next: ContactPlace) => {
    setSelection(noSelection);
    write(filters, sort, next);
  };
  const turn = (next: number) => {
    const edge = next > page ? rows.at(-1) : rows[0];
    if (query.isPlaceholderData || !edge || next < 1) return;
    if (next > page) goTo({ page: next, after: edge.id, before: '' });
    else goTo(next === 1 ? firstPlace : { page: next, after: '', before: edge.id });
  };
  const showEveryone = () => {
    setSearch('');
    change({ q: '', status: '', list_id: '', segment_id: '' });
    document.querySelector<HTMLElement>('[data-slot="table-search"] input')?.focus();
  };

  const wantsImport = params.get('import') === '1';
  useEffect(() => {
    if (!wantsImport) return;
    change({});
    if (writable) setImporting(true);
  }, [wantsImport, writable]);
  useEffect(() => setSelection(noSelection), [filtered, order]);
  useEffect(() => {
    if (searched.current === filters.q) return;
    searched.current = filters.q;
    setSearch(filters.q);
  }, [filters.q]);
  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => {
      searched.current = search;
      change({ q: search });
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  const lost = page > 1 && query.isSuccess && !query.isPlaceholderData && !rows.length;
  useEffect(() => {
    if (lost) goTo(firstPlace);
  }, [lost]);

  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadFrom(`platform/contacts/export?${contactQuery(filters, sort)}`, 'contacts.csv');
    } catch (error) {
      toast.error('The export did not work', { description: messageOf(error) });
    } finally {
      setExporting(false);
    }
  };
  const listItems = (chosen: Omit<BulkAsk, 'kind'>) =>
    lists.data?.length ? (
      lists.data.map((item) => (
        <MenuItem
          key={item.id}
          disabled={item.id === filters.list_id}
          onSelect={() => void bulk.start({ ...chosen, kind: 'add_to_segment', list: item })}
        >
          {item.name}
        </MenuItem>
      ))
    ) : (
      <MenuItem disabled>No lists yet</MenuItem>
    );

  const fields = custom.data ?? [];
  const optional: (TableColumn<ContactLine> & { usual: boolean })[] = [
    {
      id: 'opens',
      header: 'Opens',
      kind: 'number',
      width: 92,
      usual: true,
      sortable: true,
      cell: ({ opens }) => <TableNumber value={opens} />,
    },
    {
      id: 'clicks',
      header: 'Clicks',
      kind: 'number',
      width: 92,
      usual: true,
      sortable: true,
      cell: ({ clicks }) => <TableNumber value={clicks} />,
    },
    {
      id: 'last_activity_at',
      header: 'Last active',
      width: 124,
      usual: true,
      sortable: true,
      firstSort: 'descending',
      cell: ({ last_activity_at }) => (
        <DayCell value={last_activity_at} none="No open or click yet" />
      ),
    },
    {
      id: 'segments',
      header: 'Lists',
      width: 128,
      usual: false,
      sortable: true,
      firstSort: 'descending',
      cell: ListsCell,
    },
    {
      id: 'consent_source',
      header: 'Joined through',
      width: 136,
      usual: false,
      sortable: true,
      cell: ({ consent_source }) => (
        <span
          title={sourceText(consent_source)}
          className={consent_source ? undefined : styles.none}
        >
          {sourceLabel(consent_source)}
        </span>
      ),
    },
    ...fields.map(({ name, type }) => ({
      id: `properties.${name}`,
      header: name.charAt(0).toUpperCase() + name.slice(1),
      width: 96,
      usual: false,
      kind: type === 'number' ? ('number' as const) : ('text' as const),
      cell: ({ id }: ContactLine) => <CustomCell id={id} name={name} />,
    })),
    {
      id: 'created_at',
      header: 'Added',
      width: 88,
      usual: false,
      sortable: true,
      firstSort: 'descending',
      cell: ({ created_at }) => <DayCell value={created_at} none="Unknown" />,
    },
  ];
  const tableColumns: TableColumn<ContactLine>[] = [
    {
      id: 'email',
      header: 'Contact',
      sortable: true,
      cell: (contact) => {
        const name = contactName(contact);
        const status = contact.unsubscribed
          ? 'unsubscribed'
          : blockedIds?.has(contact.id)
            ? 'blocked'
            : undefined;
        return (
          <TableTitle
            leading={<Avatar name={name || contact.email} decorative />}
            title={name || contact.email}
            detail={
              <>
                {status && <span className={styles.short}>{statusLabels[status]} · </span>}
                {name ? contact.email : 'No name'}
              </>
            }
            badge={status && <ContactBadge status={status} className={styles.badge} />}
          />
        );
      },
    },
    ...optional.filter(({ id, usual }) => isShown(id, usual)),
    {
      id: 'actions',
      header: 'Actions',
      kind: 'actions',
      width: 48,
      cell: (contact) => {
        const one = { ids: [contact.id], who: contactName(contact) || contact.email };
        return (
          <RowActions>
            <Menu>
              <MenuTrigger asChild>
                <IconButton label={`Actions for ${contact.email}`} size="sm">
                  <Ellipsis aria-hidden="true" />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem
                  icon={<UserRound size={16} />}
                  onSelect={() => router.push(`/audience/contacts/${contact.id}`)}
                >
                  Open
                </MenuItem>
                <MenuItem
                  icon={<Copy size={16} />}
                  onSelect={() =>
                    void navigator.clipboard.writeText(contact.email).then(
                      () => toast.success('Email address copied'),
                      () => toast.error('Your browser did not allow the copy'),
                    )
                  }
                >
                  Copy email address
                </MenuItem>
                {writable && (
                  <>
                    <MenuSub>
                      <MenuSubTrigger icon={<ListPlus size={16} />}>Add to list</MenuSubTrigger>
                      <MenuSubContent className={styles.longMenu}>{listItems(one)}</MenuSubContent>
                    </MenuSub>
                    {list && (
                      <MenuItem
                        icon={<ListMinus size={16} />}
                        onSelect={() =>
                          void bulk.start({ ...one, kind: 'remove_from_segment', list })
                        }
                      >
                        Remove from this list
                      </MenuItem>
                    )}
                    <MenuSeparator />
                    {!contact.unsubscribed && (
                      <MenuItem
                        icon={<Ban size={16} />}
                        onSelect={() => void bulk.start({ ...one, kind: 'unsubscribe' })}
                      >
                        Unsubscribe
                      </MenuItem>
                    )}
                    <MenuItem
                      tone="danger"
                      icon={<Trash2 size={16} />}
                      onSelect={() => void bulk.start({ ...one, kind: 'delete' })}
                    >
                      Delete
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </RowActions>
        );
      },
    },
  ];
  const ids = [...selection.ids];
  const amount = selectedCount(selection, total);
  const chosen = {
    ids,
    who: people(amount),
    ...(selection.all && {
      filter: { ...matching(filters), created_before: new Date().toISOString() },
    }),
  };
  const importAction = {
    label: 'Import contacts',
    icon: <Upload size={16} />,
    onSelect: () => setImporting(true),
  };

  const table = (
    <DataTable
      label="Contacts"
      columns={tableColumns}
      rows={rows}
      rowId={({ id }) => id}
      rowName={({ email }) => email}
      rowHref={({ id }) => `/audience/contacts/${id}`}
      total={total}
      noun={filtered ? 'matching contacts' : 'contacts'}
      lines={2}
      sort={sort}
      onSortChange={(next) => write(filters, next)}
      density={density}
      loading={query.isPending}
      refreshing={query.isFetching && !query.isPending}
      selection={writable ? selection : undefined}
      onSelectionChange={setSelection}
      bulkActions={
        <>
          <Menu>
            <MenuTrigger asChild>
              <BulkAction icon={<ListPlus aria-hidden="true" />} disabled={bulk.counting}>
                Add to list
              </BulkAction>
            </MenuTrigger>
            <MenuContent side="top" className={styles.longMenu}>
              <MenuLabel>Add {people(amount)} to</MenuLabel>
              {listItems(chosen)}
            </MenuContent>
          </Menu>
          {list && (
            <BulkAction
              icon={<ListMinus aria-hidden="true" />}
              disabled={bulk.counting}
              onClick={() => void bulk.start({ ...chosen, kind: 'remove_from_segment', list })}
            >
              Remove from list
            </BulkAction>
          )}
          <BulkAction
            icon={<Ban aria-hidden="true" />}
            disabled={bulk.counting}
            onClick={() => void bulk.start({ ...chosen, kind: 'unsubscribe' })}
          >
            Unsubscribe
          </BulkAction>
          <BulkAction
            icon={<Trash2 aria-hidden="true" />}
            disabled={bulk.counting}
            onClick={() => void bulk.start({ ...chosen, kind: 'delete' })}
          >
            Delete
          </BulkAction>
        </>
      }
      empty={
        query.isError ? (
          <EmptyState
            kind="failure"
            title="Your contacts did not load"
            action={
              <Button variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
            }
            secondary={
              filtered ? (
                <Button variant="ghost" onClick={showEveryone}>
                  Show everyone
                </Button>
              ) : undefined
            }
          >
            {messageOf(query.error)}
          </EmptyState>
        ) : (
          <EmptyState
            kind="no-results"
            title="Nobody matches"
            action={
              <Button variant="outline" onClick={showEveryone}>
                Clear search and show all
              </Button>
            }
          >
            Try another word, or remove a filter.
          </EmptyState>
        )
      }
      toolbar={
        <TableToolbar
          className={styles.toolbar}
          search={
            <TableSearch
              label="Search contacts"
              value={search}
              onValueChange={setSearch}
              loading={search !== filters.q || (query.isPlaceholderData && query.isFetching)}
            />
          }
          view={
            <ViewMenu
              columns={optional.map(({ id, header, usual }) => ({
                id,
                label: header,
                shown: isShown(id, usual),
              }))}
              onColumnChange={show}
              density={density}
              onDensityChange={setDensity}
            />
          }
          action={
            <Button
              variant="outline"
              size="sm"
              leading={<Download aria-hidden="true" />}
              loading={exporting}
              disabled={!total}
              onClick={() => void exportRows()}
            >
              Export CSV
            </Button>
          }
        >
          <ContactFilterChips
            status={filters.status}
            list_id={filters.list_id}
            lists={lists.data ?? []}
            onChange={change}
          />
        </TableToolbar>
      }
      footer={
        total > 0 && (
          <Pagination
            page={page}
            total={total}
            pageSize={pageSize}
            selected={amount}
            jump={false}
            onPageChange={turn}
          />
        )
      }
    />
  );

  return (
    <>
      <AudienceHeader
        section="contacts"
        description={
          summary.data && lists.data ? (
            summary.data.total ? (
              <Reach summary={summary.data} lists={lists.data.length} />
            ) : (
              'The people you write to, and how you group them for campaigns.'
            )
          ) : summary.isPending || lists.isPending ? (
            <span className={styles.summary}>
              <Skeleton shape="text" width={320} />
            </span>
          ) : (
            'The people you write to, and how you group them for campaigns.'
          )
        }
        actions={
          writable
            ? [
                ...(list
                  ? [
                      {
                        label: 'Create campaign for list',
                        icon: <Send size={16} />,
                        href: `/broadcasts?create=1&list_id=${encodeURIComponent(list.id)}`,
                      },
                    ]
                  : []),
                {
                  label: 'Add contact',
                  icon: <Plus size={16} />,
                  onSelect: () => setAdding(true),
                },
              ]
            : []
        }
        primary={writable ? importAction : undefined}
      />
      {notice && (
        <Banner tone="amber" onDismiss={() => setNotice('')}>
          {notice}
        </Banner>
      )}
      <ImportNotice writable={writable} />
      {query.isError && rows.length > 0 && (
        <RetryBanner error={query.error} retry={() => void query.refetch()}>
          These contacts may be out of date
        </RetryBanner>
      )}
      {nobody ? (
        <EmptyState
          picture={<EmptyPicture name="contacts" />}
          title={writable ? 'Add the people you write to' : 'No contacts yet'}
          headingLevel={2}
          action={
            writable && (
              <Button
                variant="primary"
                leading={<Upload aria-hidden="true" />}
                onClick={() => setImporting(true)}
              >
                Import a file
              </Button>
            )
          }
          secondary={
            writable && (
              <Button variant="outline" onClick={() => setAdding(true)}>
                Add one person
              </Button>
            )
          }
        >
          {writable
            ? 'Bring in a CSV or Excel file, or add people one at a time. Only add people who agreed to hear from you.'
            : 'Someone who can edit this workspace has to add people first.'}
        </EmptyState>
      ) : (
        <div className={styles.body}>
          <SegmentRow
            total={summary.data?.total}
            segments={segments.data ?? []}
            chosen={filters.segment_id}
            writable={writable}
            onChoose={(id) => change({ segment_id: id })}
            onCreate={() => setSegmenting(true)}
          />
          <PageColumns
            asideLabel="Your audience"
            aside={<ContactsAside summary={summary} lists={lists} />}
          >
            {table}
          </PageColumns>
        </div>
      )}
      <AddContact
        open={adding}
        close={() => setAdding(false)}
        lists={lists.data ?? []}
        listId={filters.list_id}
        done={(contact) => {
          setNotice(
            contact.unsubscribed
              ? `${contact.email} was already in your contacts and has unsubscribed, so campaigns skip this person.`
              : '',
          );
          if (!contact.unsubscribed) toast.success(`${contact.email} saved`);
          void reload();
        }}
      />
      {importing && (
        <ContactImport
          close={() => setImporting(false)}
          complete={(listId) => {
            setSearch('');
            change({ q: '', status: '', segment_id: '', list_id: listId ?? '' });
            void reload();
          }}
        />
      )}
      {segmenting && (
        <SegmentBuilder
          segment={null}
          close={() => setSegmenting(false)}
          saved={() => {
            setSegmenting(false);
            void reload();
          }}
        />
      )}
      {bulk.dialog}
    </>
  );
}

function Reach({ summary, lists }: { summary: ContactSummary; lists: number }) {
  const on = lists ? ` on ${lists} ${lists === 1 ? 'list' : 'lists'}` : '';
  return `${people(summary.total)}${on}. ${summary.subscribed.toLocaleString('en')} of them can get your email.`;
}

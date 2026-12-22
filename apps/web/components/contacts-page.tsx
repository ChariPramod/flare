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
import { ApiError, api, date, useApi } from '../lib/api';
import type { ContactSummary } from '../lib/campaign-home';
import {
  blockedText,
  contactName,
  contactStatus,
  filterQuery,
  readFilters,
  statusLabels,
  type ContactFilters,
  type ContactRow,
  type ContactStatus,
} from '../lib/contacts';
import {
  AudienceHeader,
  day,
  messageOf,
  people,
  RetryBanner,
  useAudienceReload,
  useOpen,
} from './audience-parts';
import { AddContact } from './contact-add';
import { ContactImport, type ContactList } from './contact-import';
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
  TableTitle,
  type TableColumn,
  type TableDensity,
  type TableSelection,
} from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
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
import { StatusDot, type DotTone } from './ds/status-dot';
import { noSelection } from './ds/table-logic';
import { TableSearch, TableToolbar, ViewMenu } from './ds/table-toolbar';
import { toast } from './ds/toast';
import { SegmentBuilder } from './segment-builder';

const pageSize = 25;
const shownSegments = 4;
const everyone = 'everyone';
export const statusTones: Record<ContactStatus, DotTone> = {
  subscribed: 'sage',
  unsubscribed: 'faint',
  blocked: 'red',
};

const pillTones = { subscribed: 'sage', unsubscribed: 'neutral', blocked: 'red' } as const;

export function ContactBadge({ contact }: { contact: ContactRow }) {
  const status = contactStatus(contact);
  return <StatusPill tone={pillTones[status]}>{statusLabels[status]}</StatusPill>;
}

function StatusCell({ contact }: { contact: ContactRow }) {
  const status = contactStatus(contact);
  const detail =
    status === 'blocked'
      ? blockedText(contact.blocked_reason!)
      : status === 'unsubscribed' && contact.unsubscribed_at
        ? `since ${day(contact.unsubscribed_at)}`
        : '';
  return (
    <span className={styles.status} title={status === 'blocked' ? detail : undefined}>
      <span className={styles.statusName}>
        <StatusDot tone={statusTones[status]} />
        {statusLabels[status]}
      </span>
      {detail && (
        <span className={styles.statusDetail} data-words={status === 'blocked' || undefined}>
          {detail}
        </span>
      )}
    </span>
  );
}

async function downloadContacts(query: string) {
  const response = await fetch(`/api/contacts/export?${query}`);
  if (!response.ok) {
    const { message } = (await response.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(message ?? 'The export failed. Try again.', response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'contacts.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

type BulkKind = 'unsubscribe' | 'delete' | 'remove_from_list';
type Ask = { kind: BulkKind; ids: string[]; who: string; list?: ContactList };
const asks: Record<
  BulkKind,
  {
    title: (ask: Ask) => string;
    description: (ask: Ask) => string;
    confirm: string;
    done: (count: number, ask: Ask) => string;
  }
> = {
  unsubscribe: {
    title: ({ who }) => `Unsubscribe ${who}?`,
    description: ({ ids }) =>
      ids.length === 1
        ? 'Campaigns will skip this person from now on.'
        : 'Campaigns will skip them from now on. You can only subscribe people again one at a time.',
    confirm: 'Unsubscribe',
    done: (count) => `${people(count)} unsubscribed`,
  },
  delete: {
    title: ({ who }) => `Delete ${who}?`,
    description: () =>
      'They leave your contacts and all lists, and imports skip them from now on. Results of past campaigns stay.',
    confirm: 'Delete',
    done: (count) => `${people(count)} deleted`,
  },
  remove_from_list: {
    title: ({ who, list }) => `Remove ${who} from “${list?.name}”?`,
    description: () => 'They stay in your contacts and in their other lists.',
    confirm: 'Remove from list',
    done: (count, { list }) => `${people(count)} removed from ${list?.name}`,
  },
};

export function Contacts({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const filters = readFilters(params.toString());
  const filtered = filterQuery(filters);
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
  const [search, setSearch] = useState(filters.q);
  const searched = useRef(filters.q);
  const [selection, setSelection] = useState<TableSelection>(noSelection);
  const [density, setDensity] = useState<TableDensity>('comfortable');
  const [columns, setColumns] = useState<Record<string, boolean>>({});
  const [exporting, setExporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [segmenting, setSegmenting] = useState(false);
  const [notice, setNotice] = useState('');
  const ask = useOpen<Ask>({ kind: 'delete', ids: [], who: '' });
  const reload = useAudienceReload();

  const query = useApi<{ data: ContactRow[]; total: number }>(
    `contacts?limit=${pageSize}&page=${page}${filtered ? `&${filtered}` : ''}`,
    undefined,
    true,
  );
  const summary = useApi<ContactSummary>('contacts/summary');
  const segments = useApi<{ id: string; name: string }[]>('audience-segments');
  const lists = useApi<ContactList[]>('contact-lists');
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const list = lists.data?.find((item) => item.id === filters.list_id);
  const nobody = !filtered && query.isSuccess && !query.isPlaceholderData && total === 0;

  const write = (next: ContactFilters, nextPage = 1) => {
    const address = new URLSearchParams(filterQuery(next));
    if (nextPage > 1) address.set('page', String(nextPage));
    const text = address.toString();
    history.replaceState(null, '', `${location.pathname}${text ? `?${text}` : ''}`);
  };
  const change = (next: Partial<ContactFilters>) =>
    write({ ...readFilters(location.search), ...next });
  const goTo = (next: number) => {
    setSelection(noSelection);
    write(readFilters(location.search), next);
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
  useEffect(() => setSelection(noSelection), [filtered]);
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
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (query.data && !query.isPlaceholderData && page > lastPage) goTo(lastPage);
  }, [query.data, query.isPlaceholderData, page, lastPage]);

  const bulk = (action: string, ids: string[], listId?: string) =>
    api<{ changed: number }>('contacts/bulk', 'POST', {
      action,
      ids,
      ...(listId ? { list_id: listId } : {}),
    });
  const addToList = async (ids: string[], target: ContactList) => {
    try {
      const { changed } = await bulk('add_to_list', ids, target.id);
      toast.success(
        changed
          ? `${people(changed)} added to ${target.name}`
          : `Already in ${target.name}. Nothing changed.`,
      );
      setSelection(noSelection);
      await reload();
    } catch (error) {
      toast.error('The list did not change', { description: messageOf(error) });
    }
  };
  const confirmAsk = async () => {
    const { kind, ids, list: from } = ask.item;
    const { changed } = await bulk(kind, ids, from?.id);
    toast.success(asks[kind].done(changed, ask.item));
    setSelection(noSelection);
    await reload();
  };
  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadContacts(filtered);
    } catch (error) {
      toast.error('The export did not work', { description: messageOf(error) });
    } finally {
      setExporting(false);
    }
  };
  const listItems = (ids: string[]) =>
    lists.data?.length ? (
      lists.data.map((item) => (
        <MenuItem
          key={item.id}
          disabled={item.id === filters.list_id}
          onSelect={() => void addToList(ids, item)}
        >
          {item.name}
        </MenuItem>
      ))
    ) : (
      <MenuItem disabled>No lists yet</MenuItem>
    );

  const isShown = (id: string, usual: boolean) => columns[id] ?? usual;
  const fields = custom.data ?? [];
  const optional: (TableColumn<ContactRow> & { usual: boolean })[] = [
    {
      id: 'status',
      header: 'Status',
      width: 136,
      usual: true,
      cell: (contact) => <StatusCell contact={contact} />,
    },
    ...fields.map(({ name, type }, index) => ({
      id: `properties.${name}`,
      header: name.charAt(0).toUpperCase() + name.slice(1),
      width: 96,
      usual: index === 0,
      kind: type === 'number' ? ('number' as const) : ('text' as const),
      cell: (contact: ContactRow) => showCustomValue(contact.properties[name]),
    })),
    {
      id: 'added',
      header: 'Added',
      width: 80,
      usual: true,
      cell: ({ created_at }) => (
        <time dateTime={created_at} title={date(created_at)} className={styles.day}>
          {day(created_at)}
        </time>
      ),
    },
  ];
  const tableColumns: TableColumn<ContactRow>[] = [
    {
      id: 'contact',
      header: 'Contact',
      cell: (contact) => {
        const name = contactName(contact);
        return (
          <TableTitle
            leading={<Avatar name={name || contact.email} decorative />}
            title={name || contact.email}
            detail={name ? contact.email : 'No name'}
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
                      <MenuSubContent className={styles.longMenu}>
                        {listItems(one.ids)}
                      </MenuSubContent>
                    </MenuSub>
                    {list && (
                      <MenuItem
                        icon={<ListMinus size={16} />}
                        onSelect={() => ask.show({ ...one, kind: 'remove_from_list', list })}
                      >
                        Remove from this list
                      </MenuItem>
                    )}
                    <MenuSeparator />
                    {!contact.unsubscribed && (
                      <MenuItem
                        icon={<Ban size={16} />}
                        onSelect={() => ask.show({ ...one, kind: 'unsubscribe' })}
                      >
                        Unsubscribe
                      </MenuItem>
                    )}
                    <MenuItem
                      tone="danger"
                      icon={<Trash2 size={16} />}
                      onSelect={() => ask.show({ ...one, kind: 'delete' })}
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
  const chosen = { ids, who: people(ids.length) };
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
      noun="contacts"
      lines={2}
      density={density}
      loading={query.isPending}
      refreshing={query.isFetching && !query.isPending}
      selection={writable ? selection : undefined}
      onSelectionChange={setSelection}
      bulkActions={
        <>
          <Menu>
            <MenuTrigger asChild>
              <BulkAction icon={<ListPlus aria-hidden="true" />}>Add to list</BulkAction>
            </MenuTrigger>
            <MenuContent side="top" className={styles.longMenu}>
              <MenuLabel>Add {people(ids.length)} to</MenuLabel>
              {listItems(ids)}
            </MenuContent>
          </Menu>
          {list && (
            <BulkAction
              icon={<ListMinus aria-hidden="true" />}
              onClick={() => ask.show({ ...chosen, kind: 'remove_from_list', list })}
            >
              Remove from list
            </BulkAction>
          )}
          <BulkAction
            icon={<Ban aria-hidden="true" />}
            onClick={() => ask.show({ ...chosen, kind: 'unsubscribe' })}
          >
            Unsubscribe
          </BulkAction>
          <BulkAction
            icon={<Trash2 aria-hidden="true" />}
            onClick={() => ask.show({ ...chosen, kind: 'delete' })}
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
              onColumnChange={(id, shown) => setColumns({ ...columns, [id]: shown })}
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
            selected={ids.length}
            onPageChange={goTo}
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
      <ConfirmDialog
        open={ask.open}
        onOpenChange={(open) => !open && ask.hide()}
        onConfirm={confirmAsk}
        title={asks[ask.item.kind].title(ask.item)}
        description={asks[ask.item.kind].description(ask.item)}
        confirmLabel={asks[ask.item.kind].confirm}
        icon={
          ask.item.kind === 'delete' ? undefined : ask.item.kind === 'unsubscribe' ? (
            <Ban size={18} aria-hidden="true" />
          ) : (
            <ListMinus size={18} aria-hidden="true" />
          )
        }
      />
    </>
  );
}

function Reach({ summary, lists }: { summary: ContactSummary; lists: number }) {
  const on = lists ? ` on ${lists} ${lists === 1 ? 'list' : 'lists'}` : '';
  return `${people(summary.total)}${on}. ${summary.subscribed.toLocaleString('en')} of them can get your email.`;
}

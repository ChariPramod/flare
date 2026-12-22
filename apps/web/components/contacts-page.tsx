'use client';

import { Ban, Code, Download, ListMinus, ListPlus, Plus, Send, Trash2, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/api';
import type { ContactSummary } from '../lib/campaign-home';
import {
  contactAddress,
  contactName,
  contactQuery,
  contactStatus,
  filterQuery,
  firstPlace,
  matching,
  noContactFilters,
  readFilters,
  readPlace,
  readSort,
  statusLabels,
  type ContactFilters,
  type ContactLine,
  type ContactPlace,
  type ContactSort,
} from '../lib/contacts';
import { connectedFilter } from '../lib/connections';
import { addContactCall } from '../lib/contact-request';
import { downloadFrom } from '../lib/download';
import { ApiRequestDialog } from './api-request';
import {
  AudienceHeader,
  messageOf,
  people,
  RetryBanner,
  useAudienceReload,
} from './audience-parts';
import { AddContact } from './contact-add';
import { useContactBulk, type BulkAsk } from './contact-bulk';
import { ConnectedFilters } from './connected-filters';
import { ContactImport, type ContactList } from './contact-import';
import { ImportNotice } from './contact-import-run';
import { ContactRowMenu } from './contact-row-menu';
import { ContactsAside } from './contacts-aside';
import { ContactBadge, optionalColumns } from './contacts-cells';
import { ContactFilterChips, SegmentRow } from './contacts-filters';
import styles from './contacts.module.css';
import type { CustomFieldRow } from './custom-fields';
import { Avatar } from './ds/avatar';
import { Banner } from './ds/banner';
import { BulkAction } from './ds/bulk-bar';
import { Button } from './ds/button';
import {
  DataTable,
  TableTitle,
  type TableColumn,
  type TableDensity,
  type TableSelection,
} from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from './ds/menu';
import { PageColumns } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { Skeleton } from './ds/skeleton';
import { noSelection, selectedCount } from './ds/table-logic';
import { TableSearch, TableToolbar, ViewMenu } from './ds/table-toolbar';
import { toast } from './ds/toast';
import { SegmentBuilder } from './segment-builder';
import { useColumns } from './table-columns';

type Named = { id: string; name: string };
const pageSize = 25;

export function Contacts({ writable }: { writable: boolean }) {
  const params = useSearchParams();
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
  const [coding, setCoding] = useState<'' | 'add' | 'read'>('');
  const [segmenting, setSegmenting] = useState(false);
  const [notice, setNotice] = useState('');
  const bulk = useContactBulk(() => setSelection(noSelection));
  const reload = useAudienceReload();

  const query = useApi<{ data: ContactLine[]; total: number }>(
    `platform/contacts?include=total,properties&limit=${pageSize}&${contactQuery(filters, sort, place)}`,
    undefined,
    true,
  );
  const summary = useApi<ContactSummary>('contacts/summary');
  const segments = useApi<Named[]>('audience-segments');
  const lists = useApi<ContactList[]>('contact-lists');
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const topics = useApi<Named[]>('audience-topics');
  const named = <Row extends Named>(rows: Row[] | undefined, id: string) =>
    rows?.find((row) => row.id === id);
  const list = named(lists.data, filters.list_id);
  const group = (
    [
      ['list', 'list_id', list],
      ['segment', 'segment_id', named(segments.data, filters.segment_id)],
      ['topic', 'topic_id', named(topics.data, filters.topic_id)],
    ] as const
  ).find(([, , found]) => found);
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
    change(noContactFilters);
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

  const optional = optionalColumns(custom.data ?? []);
  const tableColumns: TableColumn<ContactLine>[] = [
    {
      id: 'email',
      header: 'Contact',
      sortable: true,
      cell: (contact) => {
        const name = contactName(contact);
        const status = contactStatus(contact);
        const stopped = status !== 'subscribed';
        return (
          <TableTitle
            leading={<Avatar name={name || contact.email} decorative />}
            title={name || contact.email}
            detail={
              <>
                {stopped && <span className={styles.short}>{statusLabels[status]} · </span>}
                {name ? contact.email : 'No name'}
              </>
            }
            badge={stopped && <ContactBadge status={status} className={styles.badge} />}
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
      cell: (contact) => (
        <ContactRowMenu
          contact={contact}
          writable={writable}
          list={list}
          listItems={listItems}
          ask={(question) => void bulk.start(question)}
        />
      ),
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
            topic_id={filters.topic_id}
            lists={lists.data ?? []}
            topics={topics.data ?? []}
            onChange={change}
          />
          <ConnectedFilters
            filter={connectedFilter(params, ['broadcast_id'])}
            onRemove={(key) => change({ [key]: '' })}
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
        actions={[
          ...(writable && group
            ? [
                {
                  label: `Create campaign for ${group[0]}`,
                  icon: <Send size={16} />,
                  href: `/broadcasts?create=1&${group[1]}=${encodeURIComponent(group[2]!.id)}`,
                },
              ]
            : []),
          ...(writable
            ? [
                {
                  label: 'Add contact',
                  icon: <Plus size={16} />,
                  onSelect: () => setAdding(true),
                },
                {
                  label: 'Add contacts from code',
                  icon: <Code size={16} />,
                  onSelect: () => setCoding('add'),
                },
              ]
            : []),
          {
            label: 'Read these contacts from code',
            icon: <Code size={16} />,
            onSelect: () => setCoding('read'),
          },
        ]}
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
            <div data-tour="audience-list">{table}</div>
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
            change({ ...noContactFilters, list_id: listId ?? '' });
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
      <ApiRequestDialog
        open={Boolean(coding)}
        onOpenChange={(open) => !open && setCoding('')}
        {...(coding === 'read'
          ? {
              title: 'Read these contacts from code',
              description:
                'The same people as in the table, with your search and filters, 100 at a time.',
              call: {
                path: '/contacts',
                query: { ...matching(filters), include: 'properties', limit: 100 },
              },
            }
          : {
              title: 'Add contacts from code',
              description:
                'Call this when someone signs up in your own app. An address that is already there keeps one contact.',
              call: addContactCall(custom.data ?? [], filters),
            })}
      />
      {bulk.dialog}
    </>
  );
}

function Reach({ summary, lists }: { summary: ContactSummary; lists: number }) {
  const on = lists ? ` on ${lists} ${lists === 1 ? 'list' : 'lists'}` : '';
  return `${people(summary.total)}${on}. ${summary.subscribed.toLocaleString('en')} of them can get your email.`;
}

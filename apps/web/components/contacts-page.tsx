'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Download, Plus, Upload } from 'lucide-react';
import { ApiError, api, date, useApi } from '../lib/api';
import {
  blockedText,
  contactName,
  contactStatus,
  filterQuery,
  readFilters,
  statusLabels,
  type ContactFilters,
  type ContactRow,
} from '../lib/contacts';
import type { ContactSummary } from '../lib/campaign-home';
import { ContactImport, type ContactList } from './contact-import';
import { Badge, Button, ConfirmButton, DataTable, ErrorBox, Field, Modal } from './ui';
import campaignStyles from './campaign-import.module.css';
import styles from './contacts.module.css';

const pageSize = 25;
const statusTone = { subscribed: 'active', unsubscribed: 'inactive', blocked: 'failed' };
export function ContactBadge({ contact }: { contact: ContactRow }) {
  const status = contactStatus(contact);
  return <Badge tone={statusTone[status]}>{statusLabels[status]}</Badge>;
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

export function Contacts({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const filters = readFilters(params.toString());
  const filtered = filterQuery(filters);
  const [search, setSearch] = useState(filters.q);
  const searched = useRef(filters.q);
  const [position, setPosition] = useState({ filtered, page: 1 });
  const page = position.filtered === filtered ? position.page : 1;
  const setPage = (next: number) => setPosition({ filtered, page: next });
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const query = useApi<{ data: ContactRow[]; total: number }>(
    `contacts?limit=${pageSize}&page=${page}${filtered ? `&${filtered}` : ''}`,
    undefined,
    true,
  );
  const summary = useApi<ContactSummary>('contacts/summary');
  const segments = useApi<{ id: string; name: string }[]>('audience-segments');
  const lists = useApi<ContactList[]>('contact-lists');
  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const list = lists.data?.find((item) => item.id === filters.list_id);
  const change = (next: Partial<ContactFilters>) => {
    const query = filterQuery({ ...readFilters(location.search), ...next });
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}`);
  };
  const reload = () => {
    setSelected([]);
    void query.refetch();
    void summary.refetch();
    void lists.refetch();
  };
  const wantsImport = params.get('import') === '1';
  useEffect(() => {
    if (!wantsImport) return;
    change({});
    if (writable) setImporting(true);
  }, [wantsImport, writable]);
  useEffect(() => {
    setPosition({ filtered, page: 1 });
    setSelected([]);
  }, [filtered]);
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
  const allSelected = rows.length > 0 && rows.every((row) => selected.includes(row.id));
  return (
    <>
      <div className={`panel-heading ${campaignStyles.contactToolbar}`}>
        <div className="actions">
          <select
            aria-label="Subscription"
            value={filters.status}
            onChange={(event) => change({ status: event.target.value })}
          >
            <option value="">Everyone{summary.data ? ` · ${summary.data.total}` : ''}</option>
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
                {summary.data ? ` · ${summary.data[value as keyof typeof statusLabels]}` : ''}
              </option>
            ))}
          </select>
          <select
            aria-label="Contact list filter"
            value={filters.list_id}
            onChange={(event) => change({ list_id: event.target.value })}
          >
            <option value="">All lists</option>
            {lists.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.contact_count}
              </option>
            ))}
          </select>
          <select
            aria-label="Contact segment"
            value={filters.segment_id}
            onChange={(event) => change({ segment_id: event.target.value })}
          >
            <option value="">All segments</option>
            {segments.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {list && writable && (
            <Link
              className="button"
              href={`/broadcasts?create=1&list_id=${encodeURIComponent(list.id)}`}
            >
              Create campaign for list
            </Link>
          )}
        </div>
        <div className="actions">
          <Button
            disabled={exporting || !total}
            onClick={() => {
              setExporting(true);
              setError(undefined);
              void downloadContacts(filtered)
                .catch(setError)
                .finally(() => setExporting(false));
            }}
          >
            <Download size={15} aria-hidden="true" />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </Button>
          <Button disabled={!writable} onClick={() => setImporting(true)}>
            <Upload size={15} aria-hidden="true" />
            Import contacts
          </Button>
          <Button className="primary" disabled={!writable} onClick={() => setAdding(true)}>
            <Plus size={15} aria-hidden="true" />
            Add contact
          </Button>
        </div>
      </div>
      <ErrorBox error={error} />
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {selected.length > 0 && (
        <BulkBar
          ids={selected}
          lists={lists.data ?? []}
          list={list}
          clear={() => setSelected([])}
          done={(message) => {
            setNotice(message);
            reload();
          }}
        />
      )}
      <div className={writable ? styles.selectable : undefined}>
        <DataTable
          label="Contacts"
          searchMode="external"
          searchPlaceholder="Search contacts"
          searchValue={search}
          onSearchChange={setSearch}
          loading={query.isPending}
          refreshing={query.isFetching && !query.isPending}
          error={query.error}
          onRetry={() => void query.refetch()}
          onRefresh={reload}
          paginate={false}
          data={rows}
          columns={[
            ...(writable
              ? [
                  {
                    id: 'select',
                    header: () => (
                      <input
                        type="checkbox"
                        aria-label="Select every contact on this page"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? [] : rows.map((row) => row.id))}
                      />
                    ),
                    cell: ({ row }: { row: { original: ContactRow } }) => (
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.original.email}`}
                        checked={selected.includes(row.original.id)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, row.original.id]
                              : selected.filter((id) => id !== row.original.id),
                          )
                        }
                      />
                    ),
                  },
                ]
              : []),
            {
              id: 'email',
              header: 'Email',
              cell: ({ row }) => (
                <Link className="strong" href={`/audience/contacts/${row.original.id}`}>
                  {row.original.email}
                </Link>
              ),
            },
            { id: 'name', header: 'Name', cell: ({ row }) => contactName(row.original) || '—' },
            {
              id: 'status',
              header: 'Subscription',
              cell: ({ row }) => (
                <>
                  <ContactBadge contact={row.original} />
                  {contactStatus(row.original) === 'blocked' && (
                    <small className={styles.reason}>
                      {blockedText(row.original.blocked_reason!)}
                    </small>
                  )}
                  {row.original.unsubscribed && row.original.unsubscribed_at && (
                    <small className={styles.reason}>{date(row.original.unsubscribed_at)}</small>
                  )}
                </>
              ),
            },
            { id: 'added', header: 'Added', cell: ({ row }) => date(row.original.created_at) },
          ]}
        />
      </div>
      <div className="server-pages">
        <span>
          {total
            ? `${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + rows.length} of ${total.toLocaleString()} ${total === 1 ? 'contact' : 'contacts'}`
            : 'No contacts to show'}
        </span>
        <Button
          disabled={page === 1 || query.isFetching}
          onClick={() => {
            setSelected([]);
            setPage(page - 1);
          }}
        >
          Previous
        </Button>
        <Button
          disabled={query.isFetching || page * pageSize >= total}
          onClick={() => {
            setSelected([]);
            setPage(page + 1);
          }}
        >
          Next
        </Button>
      </div>
      {adding && (
        <AddContact
          lists={lists.data ?? []}
          listId={filters.list_id}
          close={() => setAdding(false)}
          done={(contact) => {
            setAdding(false);
            setNotice(
              contact.unsubscribed
                ? `${contact.email} was already in your contacts and has unsubscribed, so campaigns skip this person.`
                : '',
            );
            reload();
          }}
        />
      )}
      {importing && (
        <ContactImport
          close={() => setImporting(false)}
          complete={(listId) => {
            setSearch('');
            change({ q: '', status: '', segment_id: '', list_id: listId ?? '' });
            reload();
          }}
        />
      )}
    </>
  );
}

function BulkBar({
  ids,
  lists,
  list,
  clear,
  done,
}: {
  ids: string[];
  lists: ContactList[];
  list?: ContactList;
  clear: () => void;
  done: (message: string) => void;
}) {
  const [target, setTarget] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const people = (count: number) => `${count} ${count === 1 ? 'contact' : 'contacts'}`;
  const run = async (action: string, message: (changed: number) => string, listId?: string) => {
    const { changed } = await api<{ changed: number }>('contacts/bulk', 'POST', {
      action,
      ids,
      ...(listId ? { list_id: listId } : {}),
    });
    done(message(changed));
  };
  const targetName = lists.find((item) => item.id === target)?.name;
  return (
    <section className={styles.bulk} aria-label="Selected contacts">
      <strong role="status">{people(ids.length)} selected</strong>
      <div className="actions">
        <select
          aria-label="List to add to"
          value={target}
          disabled={!lists.length || busy}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">{lists.length ? 'Choose a list' : 'No lists yet'}</option>
          {lists.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <Button
          className="compact"
          disabled={!target || busy}
          onClick={() => {
            setBusy(true);
            setError(undefined);
            void run(
              'add_to_list',
              (changed) =>
                changed
                  ? `${people(changed)} added to ${targetName}.`
                  : `Already in ${targetName}. Nothing changed.`,
              target,
            )
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          Add to list
        </Button>
        {list && (
          <ConfirmButton
            className="compact"
            title={`Remove ${people(ids.length)} from “${list.name}”?`}
            description="They stay in your contacts and in their other lists."
            onConfirm={() =>
              run(
                'remove_from_list',
                (changed) => `${people(changed)} removed from ${list.name}.`,
                list.id,
              )
            }
          >
            Remove from list
          </ConfirmButton>
        )}
        <ConfirmButton
          className="compact"
          title={`Unsubscribe ${people(ids.length)}?`}
          description="Campaigns will skip them from now on. You can only subscribe people again one at a time."
          onConfirm={() => run('unsubscribe', (changed) => `${people(changed)} unsubscribed.`)}
        >
          Unsubscribe
        </ConfirmButton>
        <ConfirmButton
          className="compact danger"
          title={`Delete ${people(ids.length)}?`}
          description="They leave your contacts and all lists, and imports skip them from now on. Results of past campaigns stay."
          onConfirm={() => run('delete', (changed) => `${people(changed)} deleted.`)}
        >
          Delete
        </ConfirmButton>
        <Button className="compact" onClick={clear}>
          Clear selection
        </Button>
      </div>
      <ErrorBox error={error} />
    </section>
  );
}

function AddContact({
  lists,
  listId,
  close,
  done,
}: {
  lists: ContactList[];
  listId: string;
  close: () => void;
  done: (contact: ContactRow) => void;
}) {
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      pending={busy}
      title="Add contact"
      description="Only add people who agreed to hear from you. An address you already have is updated, and an earlier opt-out stays."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const target = String(form.get('list') ?? '');
          setBusy(true);
          setError(undefined);
          void api<ContactRow>('contacts', 'POST', {
            email: form.get('email'),
            first_name: form.get('first_name'),
            last_name: form.get('last_name'),
          })
            .then(async (contact) => {
              if (target)
                await api('contacts/bulk', 'POST', {
                  action: 'add_to_list',
                  ids: [contact.id],
                  list_id: target,
                });
              done(contact);
            })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <Field label="Email address">
          <input name="email" required type="email" />
        </Field>
        <Field label="First name">
          <input name="first_name" maxLength={120} />
        </Field>
        <Field label="Last name">
          <input name="last_name" maxLength={120} />
        </Field>
        {lists.length > 0 && (
          <Field label="Add to a list">
            <select name="list" defaultValue={listId}>
              <option value="">No list</option>
              {lists.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <ErrorBox error={error} />
        <div className="dialog-actions">
          <Button disabled={busy} className="primary">
            Save contact
          </Button>
        </div>
      </form>
    </Modal>
  );
}

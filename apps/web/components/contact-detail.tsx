'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, date, useApi } from '../lib/api';
import { blockedText, contactName, contactStatus, type ContactRow } from '../lib/contacts';
import { deliveryLabel, deliveryTone } from '../lib/email-status';
import type { ContactList } from './contact-import';
import { ContactBadge } from './contacts-page';
import { customInput, readCustomValue, type CustomFieldRow } from './custom-fields';
import {
  Badge,
  Button,
  ConfirmButton,
  CopyButton,
  DataTable,
  ErrorBox,
  Field,
  Loading,
} from './ui';
import styles from './contacts.module.css';

type Contact = ContactRow & {
  unsubscribed_from?: string | null;
  topics?: { id: string; name: string; enabled: boolean }[];
  lists?: { id: string; name: string }[];
};
type Sent = {
  id: string;
  subject: string;
  created_at: string;
  broadcast_id: string | null;
  campaign: string | null;
  automated: boolean;
  status: string;
  opened_at: string | null;
  clicked_at: string | null;
};

export function ContactDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Contact>(`contacts/${id}`);
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const router = useRouter();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [link, setLink] = useState('');
  const change = async (path: string, method: string, body: unknown) => {
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      await api(path, method, body);
      await query.refetch();
      return true;
    } catch (error) {
      setError(error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (query.isPending || custom.isPending) return <Loading />;
  const contact = query.data;
  return (
    <>
      <Link className="back-link" href="/audience/contacts">
        ← Contacts
      </Link>
      <ErrorBox error={error || query.error || custom.error} />
      {contact && (
        <>
          <div className={styles.identity}>
            <div>
              <h2>{contact.email}</h2>
              <p className="muted">
                {[contactName(contact), `added ${date(contact.created_at)}`]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <ContactBadge contact={contact} />
          </div>
          <div className={styles.detail}>
            <section className="panel" aria-labelledby="contact-profile">
              <h2 id="contact-profile">Profile</h2>
              <form
                key={JSON.stringify([contact.first_name, contact.last_name, contact.properties])}
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  try {
                    const properties = Object.fromEntries(
                      (custom.data ?? []).map(({ name, type }) => [
                        name,
                        readCustomValue(type, form.get(`properties.${name}`)),
                      ]),
                    );
                    void change(`contacts/${id}`, 'PATCH', {
                      first_name: form.get('first_name'),
                      last_name: form.get('last_name'),
                      properties,
                    }).then(setSaved);
                  } catch (error) {
                    setError(error);
                  }
                }}
              >
                <Field label="First name">
                  <input
                    name="first_name"
                    maxLength={120}
                    defaultValue={contact.first_name}
                    disabled={!writable}
                  />
                </Field>
                <Field label="Last name">
                  <input
                    name="last_name"
                    maxLength={120}
                    defaultValue={contact.last_name}
                    disabled={!writable}
                  />
                </Field>
                {custom.data?.map(({ name, type }) => (
                  <Field key={name} label={name}>
                    {customInput(`properties.${name}`, type, contact.properties[name], !writable)}
                  </Field>
                ))}
                <p className="small muted">
                  The email address cannot change. Add a new contact for a new address.{' '}
                  <Link className={styles.link} href="/audience/properties">
                    Manage custom fields
                  </Link>
                </p>
                <div className={`actions ${styles.saveRow}`}>
                  <Button disabled={!writable || busy} className="primary">
                    Save profile
                  </Button>
                  {saved && (
                    <span className="small muted" role="status">
                      Saved
                    </span>
                  )}
                </div>
              </form>
            </section>
            <div className={styles.side}>
              <Subscription
                contact={contact}
                writable={writable}
                change={(unsubscribed) => api(`contacts/${id}`, 'PATCH', { unsubscribed })}
                refresh={() => query.refetch()}
              />
              <ListMembership contact={contact} writable={writable && !busy} change={change} />
              {contact.topics && contact.topics.length > 0 && (
                <section className="panel" aria-labelledby="contact-topics">
                  <h2 id="contact-topics">Topics</h2>
                  {contact.topics.map((topic) => (
                    <label className="preference-row" key={topic.id}>
                      <span>{topic.name}</span>
                      <input
                        type="checkbox"
                        aria-label={topic.name}
                        checked={topic.enabled}
                        disabled={!writable || busy}
                        onChange={(event) =>
                          void change(`contacts/${id}/preferences`, 'PATCH', {
                            topics: { [topic.id]: event.target.checked },
                          })
                        }
                      />
                    </label>
                  ))}
                </section>
              )}
              <section className="panel" aria-labelledby="contact-preferences">
                <h2 id="contact-preferences">Preference page</h2>
                <p>
                  A private page where this person chooses what they receive. Anyone who has the
                  link can change those choices.
                </p>
                {link ? (
                  <div className="secret-box">
                    <input readOnly aria-label="Preference link" value={link} />
                    <CopyButton value={link} label="Copy preference link" />
                  </div>
                ) : (
                  <Button
                    disabled={!writable}
                    onClick={() =>
                      void api<{ url: string }>(`contacts/${id}/preference-link`, 'POST', {}).then(
                        (result) => setLink(result.url),
                        setError,
                      )
                    }
                  >
                    Create preference link
                  </Button>
                )}
              </section>
            </div>
          </div>
          <History id={id} />
          <ConfirmButton
            className="danger"
            disabled={!writable}
            title="Delete contact?"
            description="This person leaves your contacts and receives no more campaigns. Results of past campaigns stay."
            onConfirm={async () => {
              await api(`contacts/${id}`, 'DELETE');
              router.push('/audience/contacts');
            }}
          >
            Delete contact
          </ConfirmButton>
        </>
      )}
    </>
  );
}

function Subscription({
  contact,
  writable,
  change,
  refresh,
}: {
  contact: Contact;
  writable: boolean;
  change: (unsubscribed: boolean) => Promise<unknown>;
  refresh: () => Promise<unknown>;
}) {
  const status = contactStatus(contact);
  const set = async (unsubscribed: boolean) => {
    await change(unsubscribed);
    await refresh();
  };
  return (
    <section className="panel" aria-labelledby="contact-subscription">
      <h2 id="contact-subscription">
        {status === 'subscribed' ? 'Receives your campaigns' : 'Does not receive campaigns'}
      </h2>
      {status === 'subscribed' && <p>No opt-out and no delivery problem on record.</p>}
      {status === 'unsubscribed' && (
        <p>
          Unsubscribed
          {contact.unsubscribed_at ? ` on ${date(contact.unsubscribed_at)}` : ''}
          {contact.unsubscribed_from ? ` from the campaign “${contact.unsubscribed_from}”` : ''}.
        </p>
      )}
      {contact.blocked_reason && (
        <p>
          {blockedText(contact.blocked_reason)}{' '}
          <Link className={styles.link} href="/suppressions">
            See blocked addresses
          </Link>
        </p>
      )}
      {contact.unsubscribed ? (
        <ConfirmButton
          disabled={!writable}
          title="Subscribe this person again?"
          description="Only do this if they asked you to. Writing to someone who opted out harms your reputation and may be illegal."
          onConfirm={() => set(false)}
        >
          Subscribe again
        </ConfirmButton>
      ) : (
        <ConfirmButton
          disabled={!writable}
          title="Unsubscribe this person?"
          description="Campaigns will skip them from now on."
          onConfirm={() => set(true)}
        >
          Unsubscribe
        </ConfirmButton>
      )}
    </section>
  );
}

function ListMembership({
  contact,
  writable,
  change,
}: {
  contact: Contact;
  writable: boolean;
  change: (path: string, method: string, body: unknown) => Promise<boolean>;
}) {
  const lists = useApi<ContactList[]>('contact-lists');
  const mine = contact.lists ?? [];
  const others = lists.data?.filter((list) => !mine.some((item) => item.id === list.id)) ?? [];
  const move = (action: string, listId: string) =>
    void change('contacts/bulk', 'POST', { action, ids: [contact.id], list_id: listId });
  return (
    <section className="panel" aria-labelledby="contact-lists">
      <h2 id="contact-lists">Lists</h2>
      {mine.length ? (
        <ul className={styles.memberships}>
          {mine.map((list) => (
            <li key={list.id}>
              <Link href={`/audience/contacts?list_id=${list.id}`}>{list.name}</Link>
              <Button
                className="compact"
                disabled={!writable}
                aria-label={`Remove from ${list.name}`}
                onClick={() => move('remove_from_list', list.id)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>Not in any list.</p>
      )}
      {others.length > 0 && (
        <select
          aria-label="Add to a list"
          value=""
          disabled={!writable}
          onChange={(event) => move('add_to_list', event.target.value)}
        >
          <option value="">Add to a list…</option>
          {others.map((list) => (
            <option key={list.id} value={list.id}>
              {list.name}
            </option>
          ))}
        </select>
      )}
    </section>
  );
}

function History({ id }: { id: string }) {
  const query = useApi<Sent[]>(`contacts/${id}/activity`);
  return (
    <section className={styles.history} aria-labelledby="contact-history">
      <h2 id="contact-history">What this person received</h2>
      <DataTable
        label="Emails to this contact"
        searchMode="none"
        urlStateKey="history"
        loading={query.isPending}
        refreshing={query.isFetching && !query.isPending}
        error={query.error}
        onRetry={() => void query.refetch()}
        onRefresh={() => void query.refetch()}
        data={query.data ?? []}
        columns={[
          {
            accessorKey: 'subject',
            header: 'Email',
            cell: ({ row }) => (
              <Link className="strong" href={`/emails/${row.original.id}`}>
                {row.original.subject || 'No subject'}
              </Link>
            ),
          },
          {
            id: 'source',
            header: 'Sent by',
            cell: ({ row }) =>
              row.original.broadcast_id ? (
                <Link href={`/broadcasts/${row.original.broadcast_id}`}>
                  {row.original.campaign}
                </Link>
              ) : row.original.automated ? (
                'Automation'
              ) : (
                'Single email'
              ),
          },
          {
            accessorKey: 'status',
            header: 'Delivery',
            cell: ({ row }) => (
              <Badge tone={deliveryTone(row.original.status)}>
                {deliveryLabel(row.original.status)}
              </Badge>
            ),
          },
          {
            id: 'did',
            header: 'What they did',
            cell: ({ row }) =>
              row.original.clicked_at
                ? `Clicked ${date(row.original.clicked_at)}`
                : row.original.opened_at
                  ? `Opened ${date(row.original.opened_at)}`
                  : '—',
          },
          {
            accessorKey: 'created_at',
            header: 'Date',
            cell: ({ getValue }) => date(getValue()),
          },
        ]}
      />
    </section>
  );
}

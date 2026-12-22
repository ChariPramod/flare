'use client';

import { Ban, Eraser, ListPlus, MailCheck, Plus, Trash2, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import { api, date, isUnknownItem, useApi } from '../lib/api';
import {
  blockedText,
  contactName,
  contactStatus,
  sourceLabel,
  sourceText,
  type ContactLine,
  type ContactRow,
} from '../lib/contacts';
import { day, messageOf, RetryBanner, useAudienceReload } from './audience-parts';
import styles from './contact-detail.module.css';
import { EraseContact } from './contact-erase';
import { ContactHistory } from './contact-history';
import type { ContactList } from './contact-import';
import { ContactBadge } from './contacts-page';
import {
  customProblem,
  customText,
  CustomValueInput,
  readCustomValue,
  showCustomValue,
  type CustomFieldRow,
} from './custom-fields';
import { Avatar } from './ds/avatar';
import { Button, IconButton } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { ConfirmDialog } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { SettingList, SettingRow } from './ds/form-layout';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { useLeaveGuard } from './ds/leave-guard';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns, SectionCard } from './ds/page-layout';
import { Skeleton, SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { Switch } from './ds/switch';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { UnsavedBar } from './ds/unsaved-bar';
import { PageTrail } from './page-trail';

type Contact = ContactRow & {
  unsubscribed_from?: string | null;
  topics?: { id: string; name: string; enabled: boolean }[];
  lists?: { id: string; name: string }[];
};
type Question = 'delete' | 'unsubscribe' | 'subscribe';

const back = { label: 'Contacts', href: '/audience/contacts' };

export function ContactDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Contact>(`contacts/${id}`);
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const contact = query.data;
  const failed = query.error ?? custom.error;
  if (!contact || !custom.data)
    return (
      <PageBody>
        {failed ? (
          <>
            <PageHeader title="Contact" back={back} />
            {isUnknownItem(query.error) ? (
              <EmptyState
                kind="no-results"
                title="This person is not in your contacts"
                headingLevel={2}
                action={
                  <Button variant="outline" href="/audience/contacts">
                    See all contacts
                  </Button>
                }
              >
                They may have been deleted, or the link belongs to another environment.
              </EmptyState>
            ) : (
              <RetryBanner
                error={failed}
                retry={() => {
                  void query.refetch();
                  void custom.refetch();
                }}
              >
                This contact did not load
              </RetryBanner>
            )}
          </>
        ) : (
          <SkeletonSwap
            loading
            label="Loading this contact"
            skeleton={
              <div className={styles.waiting}>
                <Skeleton shape="text" width={220} height={24} />
                <Skeleton shape="text" width={300} />
                <PageColumns asideLabel="Loading" aside={<SkeletonCard lines={3} />}>
                  <SkeletonCard lines={6} />
                </PageColumns>
              </div>
            }
          >
            {null}
          </SkeletonSwap>
        )}
      </PageBody>
    );
  return <Person contact={contact} fields={custom.data} writable={writable} error={failed} />;
}

function Person({
  contact,
  fields,
  writable,
  error,
}: {
  contact: Contact;
  fields: CustomFieldRow[];
  writable: boolean;
  error: unknown;
}) {
  const router = useRouter();
  const reload = useAudienceReload();
  const [question, setQuestion] = useState<Question>('delete');
  const [asking, setAsking] = useState(false);
  const [erasing, setErasing] = useState(false);
  const name = contactName(contact);
  const title = name || contact.email;
  const ask = (next: Question) => {
    setQuestion(next);
    setAsking(true);
  };
  const setSubscribed = async (subscribed: boolean) => {
    await api(`contacts/${contact.id}`, 'PATCH', { unsubscribed: !subscribed });
    toast.success(subscribed ? 'Subscribed again' : 'Unsubscribed');
    await reload();
  };
  const questions = {
    delete: {
      title: 'Delete contact?',
      description:
        'This person leaves your contacts and receives no more campaigns. Results of past campaigns stay.',
      confirmLabel: 'Delete contact',
      icon: undefined,
      onConfirm: async () => {
        await api(`contacts/${contact.id}`, 'DELETE');
        toast.success('Contact deleted');
        router.push('/audience/contacts');
      },
    },
    unsubscribe: {
      title: 'Unsubscribe this person?',
      description: 'Campaigns will skip them from now on.',
      confirmLabel: 'Unsubscribe',
      icon: <Ban size={18} aria-hidden="true" />,
      onConfirm: () => setSubscribed(false),
    },
    subscribe: {
      title: 'Subscribe this person again?',
      description:
        'Only do this if they asked you to. Writing to someone who opted out harms your reputation and may be illegal.',
      confirmLabel: 'Subscribe again',
      icon: <MailCheck size={18} aria-hidden="true" />,
      onConfirm: () => setSubscribed(true),
    },
  };
  return (
    <PageBody>
      <PageHeader
        back={back}
        title={
          <span className={styles.person}>
            <Avatar name={title} size="lg" decorative />
            {title}
          </span>
        }
        status={<ContactBadge status={contactStatus(contact)} />}
        description={[name && contact.email, `Added ${date(contact.created_at)}`]
          .filter(Boolean)
          .join(' · ')}
        actions={
          writable
            ? [
                contact.unsubscribed
                  ? {
                      label: 'Subscribe again',
                      icon: <MailCheck size={16} />,
                      onSelect: () => ask('subscribe'),
                    }
                  : {
                      label: 'Unsubscribe',
                      icon: <Ban size={16} />,
                      onSelect: () => ask('unsubscribe'),
                    },
                {
                  label: 'Delete contact',
                  icon: <Trash2 size={16} />,
                  danger: true,
                  onSelect: () => ask('delete'),
                },
                {
                  label: 'Erase personal data',
                  icon: <Eraser size={16} />,
                  danger: true,
                  onSelect: () => setErasing(true),
                },
              ]
            : []
        }
      />
      <PageTrail items={[{ label: title }]} />
      {error !== null && error !== undefined && (
        <RetryBanner error={error} retry={() => void reload()}>
          This contact may be out of date
        </RetryBanner>
      )}
      <PageColumns
        asideLabel="What this person receives"
        aside={
          <>
            <Subscription contact={contact} />
            <Lists contact={contact} writable={writable} />
            {contact.topics && contact.topics.length > 0 && (
              <Topics id={contact.id} topics={contact.topics} writable={writable} />
            )}
            {writable && <PreferencePage id={contact.id} />}
          </>
        }
      >
        <Details contact={contact} fields={fields} writable={writable} />
        <ContactHistory id={contact.id} />
      </PageColumns>
      <ConfirmDialog open={asking} onOpenChange={setAsking} {...questions[question]} />
      <EraseContact
        id={contact.id}
        open={erasing}
        close={() => setErasing(false)}
        left={() => {
          router.push('/audience/contacts');
          void reload();
        }}
      />
    </PageBody>
  );
}

function DetailRow({
  label,
  mono,
  problem,
  children,
}: {
  label: string;
  mono?: boolean;
  problem?: string;
  children: ReactNode;
}) {
  return (
    <Field
      label={<span data-mono={mono || undefined}>{label}</span>}
      error={problem}
      className={styles.row}
    >
      {children}
    </Field>
  );
}

function Details({
  contact,
  fields,
  writable,
}: {
  contact: Contact;
  fields: CustomFieldRow[];
  writable: boolean;
}) {
  const reload = useAudienceReload();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [checked, setChecked] = useState(false);
  const saved: Record<string, string> = {
    first_name: contact.first_name ?? '',
    last_name: contact.last_name ?? '',
    ...Object.fromEntries(
      fields.map(({ name }) => [`properties.${name}`, customText(contact.properties[name])]),
    ),
  };
  const value = (key: string) => edits[key] ?? saved[key] ?? '';
  const edit = (key: string) => (next: string) => {
    setFailure('');
    setEdits({ ...edits, [key]: next });
  };
  const count = Object.keys(edits).filter((key) => edits[key] !== saved[key]).length;
  const { nudge } = useLeaveGuard(count > 0);
  const problemOf = ({ name, type }: CustomFieldRow) =>
    checked ? customProblem(type, value(`properties.${name}`)) : '';
  const save = async () => {
    setChecked(true);
    if (fields.some(({ name, type }) => customProblem(type, value(`properties.${name}`)))) {
      setFailure('One value needs another look');
      return;
    }
    setSaving(true);
    setFailure('');
    try {
      await api(`contacts/${contact.id}`, 'PATCH', {
        first_name: value('first_name'),
        last_name: value('last_name'),
        properties: Object.fromEntries(
          fields.map(({ name, type }) => [
            name,
            readCustomValue(type, value(`properties.${name}`)),
          ]),
        ),
      });
      await reload();
      setEdits({});
      setChecked(false);
      toast.success('Contact saved');
    } catch (error) {
      setFailure(messageOf(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SectionCard
        title="Details"
        note={writable ? 'The email address cannot change.' : undefined}
        link={{
          label: writable ? 'Edit fields' : 'See fields',
          href: '/audience/properties',
        }}
      >
        <KeyValueList>
          <KeyValue label="Email address" copy={contact.email}>
            {contact.email}
          </KeyValue>
          {!writable && (
            <>
              <KeyValue label="First name">{contact.first_name || '–'}</KeyValue>
              <KeyValue label="Last name">{contact.last_name || '–'}</KeyValue>
              {fields.map(({ name }) => (
                <KeyValue key={name} label={name}>
                  {showCustomValue(contact.properties[name])}
                </KeyValue>
              ))}
            </>
          )}
        </KeyValueList>
        {writable && (
          <div className={styles.rows}>
            {[
              ['first_name', 'First name'],
              ['last_name', 'Last name'],
            ].map(([key, label]) => (
              <DetailRow key={key} label={label!}>
                <Input
                  maxLength={120}
                  autoComplete="off"
                  placeholder="Not set"
                  value={value(key!)}
                  onChange={(event) => edit(key!)(event.target.value)}
                />
              </DetailRow>
            ))}
            {fields.map((field) => (
              <DetailRow key={field.name} label={field.name} mono problem={problemOf(field)}>
                <CustomValueInput
                  type={field.type}
                  value={value(`properties.${field.name}`)}
                  onValueChange={edit(`properties.${field.name}`)}
                />
              </DetailRow>
            ))}
          </div>
        )}
      </SectionCard>
      {writable && (
        <UnsavedBar
          className={styles.save}
          count={count}
          saving={saving}
          error={failure || undefined}
          nudge={nudge}
          onSave={() => void save()}
          onDiscard={() => {
            setEdits({});
            setFailure('');
            setChecked(false);
          }}
        />
      )}
    </>
  );
}

function Subscription({ contact }: { contact: Contact }) {
  const status = contactStatus(contact);
  const { data: line } = useApi<ContactLine>(`platform/contacts/${contact.id}`);
  return (
    <SectionCard
      title={status === 'subscribed' ? 'Receives your campaigns' : 'Does not receive campaigns'}
    >
      <div className={styles.words}>
        {status === 'subscribed' && <p>No opt-out and no delivery problem on record.</p>}
        {status === 'unsubscribed' && (
          <p>
            Unsubscribed
            {contact.unsubscribed_at ? ` on ${day(contact.unsubscribed_at)}` : ''}
            {contact.unsubscribed_from ? ` from the campaign “${contact.unsubscribed_from}”` : ''}.
          </p>
        )}
        {contact.blocked_reason && (
          <p>
            {blockedText(contact.blocked_reason)}{' '}
            <TextLink href="/suppressions">See blocked addresses</TextLink>
          </p>
        )}
      </div>
      {line && (
        <dl className={styles.facts}>
          <dt>Opens</dt>
          <dd>{line.opens.toLocaleString('en')}</dd>
          <dt>Clicks</dt>
          <dd>{line.clicks.toLocaleString('en')}</dd>
          <dt>Last active</dt>
          <dd>{line.last_activity_at ? date(line.last_activity_at) : 'Not yet'}</dd>
          <dt>Joined through</dt>
          <dd title={sourceText(line.consent_source)}>{sourceLabel(line.consent_source)}</dd>
        </dl>
      )}
    </SectionCard>
  );
}

function Lists({ contact, writable }: { contact: Contact; writable: boolean }) {
  const lists = useApi<ContactList[]>('contact-lists');
  const reload = useAudienceReload();
  const [busy, setBusy] = useState('');
  const mine = contact.lists ?? [];
  const others = lists.data?.filter((list) => !mine.some((item) => item.id === list.id)) ?? [];
  const move = async (action: string, list: { id: string; name: string }) => {
    setBusy(list.id);
    try {
      await api('contacts/bulk', 'POST', { action, ids: [contact.id], list_id: list.id });
      await reload();
      toast.success(
        action === 'add_to_list' ? `Added to ${list.name}` : `Removed from ${list.name}`,
      );
    } catch (error) {
      toast.error('The list did not change', { description: messageOf(error) });
    } finally {
      setBusy('');
    }
  };
  return (
    <SectionCard
      title="Lists"
      action={
        writable && others.length > 0 ? (
          <Menu>
            <MenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                className={styles.add}
                leading={<Plus aria-hidden="true" />}
                loading={Boolean(busy)}
              >
                Add to a list
              </Button>
            </MenuTrigger>
            <MenuContent align="end" className={styles.longMenu}>
              {others.map((list) => (
                <MenuItem
                  key={list.id}
                  icon={<ListPlus size={16} />}
                  onSelect={() => void move('add_to_list', list)}
                >
                  {list.name}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        ) : undefined
      }
    >
      {mine.length ? (
        <ul className={styles.lists}>
          {mine.map((list) => (
            <li key={list.id}>
              <TextLink variant="quiet" href={`/audience/contacts?list_id=${list.id}`}>
                {list.name}
              </TextLink>
              {writable && (
                <IconButton
                  label={`Remove from ${list.name}`}
                  size="xs"
                  loading={busy === list.id}
                  onClick={() => void move('remove_from_list', list)}
                >
                  <X aria-hidden="true" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.words}>
          <p>Not in any list.</p>
        </div>
      )}
    </SectionCard>
  );
}

function Topics({
  id,
  topics,
  writable,
}: {
  id: string;
  topics: NonNullable<Contact['topics']>;
  writable: boolean;
}) {
  const reload = useAudienceReload();
  const [moving, setMoving] = useState<Record<string, boolean>>({});
  const set = async (topic: { id: string; name: string }, enabled: boolean) => {
    setMoving((now) => ({ ...now, [topic.id]: enabled }));
    try {
      await api(`contacts/${id}/preferences`, 'PATCH', { topics: { [topic.id]: enabled } });
      await reload();
    } catch (error) {
      toast.error(`${topic.name} did not change`, { description: messageOf(error) });
    } finally {
      setMoving(({ [topic.id]: _done, ...rest }) => rest);
    }
  };
  return (
    <SectionCard title="Topics">
      <SettingList className={styles.topics}>
        {topics.map((topic) => (
          <SettingRow key={topic.id} label={topic.name}>
            {(names) =>
              writable ? (
                <Switch
                  {...names}
                  checked={moving[topic.id] ?? topic.enabled}
                  onCheckedChange={(enabled) => void set(topic, enabled)}
                />
              ) : (
                <span id={names.id} className={styles.answer}>
                  {topic.enabled ? 'Receives it' : 'Does not receive it'}
                </span>
              )
            }
          </SettingRow>
        ))}
      </SettingList>
    </SectionCard>
  );
}

function PreferencePage({ id }: { id: string }) {
  const field = useId();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      setLink((await api<{ url: string }>(`contacts/${id}/preference-link`, 'POST', {})).url);
    } catch (error) {
      toast.error('The link was not created', { description: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionCard
      title="Preference page"
      description="A private page where this person chooses what they receive. Anyone who has the link can change those choices."
    >
      {link ? (
        <Input
          id={field}
          aria-label="Preference link"
          readOnly
          mono
          size="sm"
          value={link}
          trailing={<CopyButton value={link} label="Copy preference link" size="xs" />}
        />
      ) : (
        <Button variant="outline" size="sm" loading={busy} onClick={() => void create()}>
          Create preference link
        </Button>
      )}
    </SectionCard>
  );
}

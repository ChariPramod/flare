'use client';

import { ListPlus, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { api, date, useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import {
  blockedText,
  contactStatus,
  sourceLabel,
  sourceText,
  type ContactLine,
  type ContactRow,
} from '../lib/contacts';
import { day, messageOf, useAudienceReload } from './audience-parts';
import styles from './contact-detail.module.css';
import type { ContactList } from './contact-import';
import { Button, IconButton } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { SettingList, SettingRow } from './ds/form-layout';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { SectionCard } from './ds/page-layout';
import { Switch } from './ds/switch';
import { Input } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';

export type Contact = ContactRow & {
  unsubscribed_from?: string | null;
  topics?: { id: string; name: string; enabled: boolean }[];
  lists?: { id: string; name: string }[];
};

export function ContactAside({ contact, writable }: { contact: Contact; writable: boolean }) {
  return (
    <>
      <Subscription contact={contact} />
      <Lists contact={contact} writable={writable} />
      {contact.topics && contact.topics.length > 0 && (
        <Topics id={contact.id} topics={contact.topics} writable={writable} />
      )}
      {writable && <PreferencePage id={contact.id} />}
    </>
  );
}

function Reached({ count, contact, step }: { count: number; contact: string; step: string }) {
  const text = count.toLocaleString('en');
  if (!count) return text;
  return (
    <TextLink
      variant="quiet"
      href={hrefOf('email', { filter: { contact_id: contact, reached: step } })}
    >
      {text}
    </TextLink>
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
          <dd>
            <Reached count={line.opens} contact={contact.id} step="opened" />
          </dd>
          <dt>Clicks</dt>
          <dd>
            <Reached count={line.clicks} contact={contact.id} step="clicked" />
          </dd>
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
              <TextLink variant="quiet" href={hrefOf('list', list)}>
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

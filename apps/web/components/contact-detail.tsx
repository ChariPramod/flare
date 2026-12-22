'use client';

import { Ban, Code, Eraser, MailCheck, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, date, isUnknownItem, useApi } from '../lib/api';
import { updateContactCall } from '../lib/contact-request';
import { contactName, contactStatus } from '../lib/contacts';
import { ApiRequestDialog } from './api-request';
import { RetryBanner, useAudienceReload } from './audience-parts';
import { Connections } from './connections';
import styles from './contact-detail.module.css';
import { ContactAside, type Contact } from './contact-aside';
import { EraseContact } from './contact-erase';
import { ContactFields } from './contact-fields';
import { ContactHistory } from './contact-history';
import { ContactBadge } from './contacts-cells';
import { type CustomFieldRow } from './custom-fields';
import { Avatar } from './ds/avatar';
import { Button } from './ds/button';
import { ConfirmDialog } from './ds/dialog';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns } from './ds/page-layout';
import { Skeleton, SkeletonCard, SkeletonSwap } from './ds/skeleton';
import { toast } from './ds/toast';
import { PageTrail } from './page-trail';

const shownBeside = ['list', 'audience-topic'] as const;
const nothingYet = {
  'inbox-thread': null,
  suppression: null,
  segment: null,
  subscriber: null,
  'automation-run': null,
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
  const [coding, setCoding] = useState(false);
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
        actions={[
          ...(writable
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
              ]
            : []),
          {
            label: 'Update from code',
            icon: <Code size={16} />,
            onSelect: () => setCoding(true),
          },
          ...(writable
            ? [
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
            : []),
        ]}
      />
      <PageTrail items={[{ label: title }]} />
      {error !== null && error !== undefined && (
        <RetryBanner error={error} retry={() => void reload()}>
          This contact may be out of date
        </RetryBanner>
      )}
      <PageColumns
        asideLabel="What this person receives"
        aside={<ContactAside contact={contact} writable={writable} />}
      >
        <ContactFields contact={contact} fields={fields} writable={writable} />
        <ContactHistory id={contact.id} />
        <Connections kind="contact" id={contact.id} skip={[...shownBeside]} missing={nothingYet} />
      </PageColumns>
      <ApiRequestDialog
        open={coding}
        onOpenChange={setCoding}
        title="Update this contact from code"
        description="Call this when something changes in your own app, such as a plan. Fields you leave out keep their value."
        call={updateContactCall(contact, fields)}
      />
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

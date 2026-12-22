'use client';

import { Pencil, Play, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { date, isMissing, pretty, useApi } from '../../lib/api';
import { Connections } from '../connections';
import { Avatar } from '../ds/avatar';
import { CodeBlock } from '../ds/code-block';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageColumns, SectionCard } from '../ds/page-layout';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, NotFound, ProblemBanner, ReadOnly } from '../sending-parts';
import { SubscriberInbox } from '../subscriber-inbox';
import styles from './people.module.css';
import { personName, type Person } from './person';
import { DeletePerson } from './person-delete';
import { PersonPreferences } from './person-preferences';
import { PersonRuns } from './person-runs';
import { PersonSend } from './person-send';
import { PersonTopics } from './person-topics';
import { SubscriberDialog } from './subscriber-form';

const back = { label: 'Subscribers', href: '/subscribers' };

export function SubscriberDetail({ id, writable }: { id: string; writable: boolean }) {
  const router = useRouter();
  const query = useApi<Person>(`platform/subscribers/${encodeURIComponent(id)}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sending, setSending] = useState(false);
  if (query.isPending) return <DetailSkeleton label="Loading this subscriber" />;
  if (!query.data)
    return (
      <PageBody>
        <PageHeader title="Subscriber" back={back} />
        <NotFound
          title={
            isMissing(query.error)
              ? 'There is no subscriber with this ID'
              : 'This subscriber could not be loaded'
          }
          error={query.error}
          back={{ label: 'See all subscribers', href: '/subscribers' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const person = query.data;
  const name = personName(person);
  return (
    <PageBody>
      <PageHeader
        back={back}
        title={
          <span className={styles.person}>
            <Avatar name={name} size="lg" decorative />
            <span>{name}</span>
          </span>
        }
        description={[person.email, `Added ${date(person.created_at)}`].filter(Boolean).join(' · ')}
        primary={
          writable
            ? {
                label: 'Send a workflow',
                icon: <Play size={16} aria-hidden="true" />,
                onSelect: () => setSending(true),
              }
            : undefined
        }
        actions={
          writable
            ? [
                {
                  label: 'Edit profile',
                  icon: <Pencil size={16} />,
                  onSelect: () => setEditing(true),
                },
                {
                  label: 'Delete person',
                  icon: <Trash2 size={16} />,
                  danger: true,
                  onSelect: () => setDeleting(true),
                },
              ]
            : []
        }
      />
      <PageTrail items={[{ label: name }]} />
      {!writable && (
        <ReadOnly>
          You can see everything about this person. Changes need the editor, admin or owner role.
        </ReadOnly>
      )}
      <ProblemBanner
        title="This page may be out of date"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <PageColumns
        asideLabel="About this person"
        aside={
          <>
            <ProfileCard person={person} />
            <PersonTopics id={id} writable={writable} />
          </>
        }
      >
        <PersonRuns id={id} />
        <SubscriberInbox id={id} writable={writable} />
        <PersonPreferences id={id} writable={writable} />
        <Connections kind="subscriber" id={id} skip={['topic']} />
      </PageColumns>
      <SubscriberDialog open={editing} close={() => setEditing(false)} subscriber={person} />
      <PersonSend person={person} open={sending} close={() => setSending(false)} />
      <DeletePerson
        person={person}
        open={deleting}
        close={() => setDeleting(false)}
        left={() => router.push('/subscribers')}
      />
    </PageBody>
  );
}

function ProfileCard({ person }: { person: Person }) {
  const rows: [string, string | null][] = [
    ['Email address', person.email],
    ['Phone number', person.phone],
    ['Language', person.locale],
    ['Time zone', person.timezone],
  ];
  return (
    <SectionCard title="Profile">
      <div className={styles.fields}>
        <KeyValueList>
          <KeyValue label="Subscriber ID" mono copy={person.subscriber_id}>
            {person.subscriber_id}
          </KeyValue>
          {rows.map(([label, value]) => (
            <KeyValue key={label} label={label} copy={value || undefined}>
              {value || <span className={styles.none}>Not set</span>}
            </KeyValue>
          ))}
        </KeyValueList>
        {Object.keys(person.data).length > 0 && (
          <CodeBlock code={pretty(person.data)} language="Custom data" className={styles.data} />
        )}
      </div>
    </SectionCard>
  );
}

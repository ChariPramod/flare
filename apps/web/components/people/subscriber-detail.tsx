'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, date, isMissing, pretty, useApi, type WorkflowRow } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { CodeBlock } from '../ds/code-block';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageColumns, SectionCard } from '../ds/page-layout';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, NotFound, ProblemBanner, ReadOnly } from '../sending-parts';
import { SubscriberInbox } from '../subscriber-inbox';
import { kindName } from '../workflows/steps';
import styles from './people.module.css';
import { personName, type Person } from './person';
import { DeletePerson } from './person-delete';
import { PersonRuns } from './person-runs';
import { PersonTopics } from './person-topics';
import { allChannels, PreferenceGrid, type PreferenceRow } from './preference-grid';
import { preferenceSource } from './run-words';
import { SubscriberDialog } from './subscriber-form';

const back = { label: 'Subscribers', href: '/subscribers' };
const every = 'every workflow';

export function SubscriberDetail({ id, writable }: { id: string; writable: boolean }) {
  const router = useRouter();
  const query = useApi<Person>(`platform/subscribers/${encodeURIComponent(id)}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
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
        <PreferenceCard id={id} writable={writable} />
      </PageColumns>
      <SubscriberDialog open={editing} close={() => setEditing(false)} subscriber={person} />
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

type Preferences = {
  global: Record<string, boolean>;
  workflows: {
    workflowId: string;
    name: string;
    resolved: Record<string, { enabled: boolean; source: string; why: string }>;
  }[];
};

function PreferenceCard({ id, writable }: { id: string; writable: boolean }) {
  const path = `subscribers/${encodeURIComponent(id)}/preferences`;
  const client = useQueryClient();
  const query = useApi<Preferences>(path);
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const steps = new Map(
    workflows.data?.data.map((row) => [
      row.identifier,
      new Set(row.definition.steps.map(({ type }) => type)),
    ]),
  );
  const saved = query.data;
  const rows: PreferenceRow[] = saved
    ? [
        {
          id: every,
          name: 'Every workflow',
          channels: Object.fromEntries(
            allChannels.map((channel) => [channel, saved.global[channel] ?? true]),
          ),
        },
        ...saved.workflows.map(({ workflowId, name, resolved }) => {
          const used = allChannels.filter(
            (channel) => resolved[channel] && (steps.get(workflowId)?.has(channel) ?? true),
          );
          const off = used.filter((channel) => !resolved[channel]!.enabled);
          return {
            id: workflowId,
            name,
            detail: off
              .map(
                (channel) =>
                  `${kindName(channel)} off: ${preferenceSource[resolved[channel]!.source] ?? resolved[channel]!.why}`,
              )
              .join('. '),
            channels: Object.fromEntries(
              used.map((channel) => [channel, resolved[channel]!.enabled]),
            ),
          };
        }),
      ]
    : [];
  const change = async (row: PreferenceRow, channel: string, enabled: boolean) => {
    const own = saved!.workflows.find(({ workflowId }) => workflowId === row.id);
    const kept = own
      ? Object.fromEntries(
          Object.entries(own.resolved)
            .filter(([, { source }]) => source === 'subscriber workflow')
            .map(([key, value]) => [key, value.enabled]),
        )
      : saved!.global;
    setBusy(true);
    setProblem(undefined);
    try {
      await api(path, 'PUT', {
        ...(own && { workflowId: row.id }),
        channels: { ...kept, [channel]: enabled },
      });
      await query.refetch();
      await client.invalidateQueries({ queryKey: ['inbox', id] });
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionCard
      title="Channel preferences"
      description="What this person agreed to receive. A choice for one workflow wins over the choice for every workflow. Critical workflows ignore both and are not listed."
    >
      <div className={styles.fields}>
        <ProblemBanner
          title={query.error ? 'The preferences did not load' : 'The preference was not saved'}
          error={query.error ?? problem}
          busy={query.isFetching}
          onRetry={query.error ? () => void query.refetch() : undefined}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading preferences"
          skeleton={
            <>
              <SkeletonRow columns={4} />
              <SkeletonRow columns={4} />
            </>
          }
        >
          {saved && (
            <PreferenceGrid
              label="Channel preferences"
              rows={rows}
              channels={allChannels}
              writable={writable}
              busy={busy}
              onChange={(row, channel, enabled) => void change(row, channel, enabled)}
            />
          )}
        </SkeletonSwap>
      </div>
    </SectionCard>
  );
}

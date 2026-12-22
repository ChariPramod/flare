'use client';

import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { api, date, isMissing, pretty, useApi, type WorkflowRow } from '../../lib/api';
import { messageOf } from '../audience-parts';
import { Avatar } from '../ds/avatar';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { EmptyState } from '../ds/empty-state';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageColumns, SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { Field } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, NotFound, ProblemBanner, ReadOnly } from '../sending-parts';
import { SubscriberInbox } from '../subscriber-inbox';
import type { RunSummary } from '../workflows/run-text';
import { kindName } from '../workflows/steps';
import styles from './people.module.css';
import { allChannels, PreferenceGrid, type PreferenceRow } from './preference-grid';
import { RunList } from './run-list';
import { preferenceSource } from './run-words';
import { SubscriberDialog, subscriberName, type Subscriber } from './subscriber-form';

const back = { label: 'Subscribers', href: '/subscribers' };
const every = 'every workflow';

export function SubscriberDetail({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Subscriber>(`subscribers/${encodeURIComponent(id)}`);
  const [editing, setEditing] = useState(false);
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
  const { profile } = person;
  const name = subscriberName(person);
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
        description={[profile.email, `Added ${date(person.created_at)}`]
          .filter(Boolean)
          .join(' · ')}
        actions={
          writable
            ? [
                {
                  label: 'Edit profile',
                  icon: <Pencil size={16} />,
                  onSelect: () => setEditing(true),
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
            {writable && <TopicCard id={id} />}
          </>
        }
      >
        <SubscriberInbox id={id} writable={writable} />
        <RecentRuns id={id} />
        <PreferenceCard id={id} writable={writable} />
      </PageColumns>
      <SubscriberDialog open={editing} close={() => setEditing(false)} subscriber={person} />
    </PageBody>
  );
}

function ProfileCard({ person }: { person: Subscriber }) {
  const { profile } = person;
  const data = profile.data ?? {};
  const rows: [string, string | null | undefined][] = [
    ['Email address', profile.email],
    ['Phone number', profile.phone],
    ['Language', profile.locale],
    ['Time zone', profile.timezone],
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
        {Object.keys(data).length > 0 && (
          <CodeBlock code={pretty(data)} language="Custom data" className={styles.data} />
        )}
      </div>
    </SectionCard>
  );
}

const watched = 20;
const shownRuns = 10;

function RecentRuns({ id }: { id: string }) {
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const known = workflows.data?.data ?? [];
  const asked = known
    .toSorted((one, other) => other.updated_at.localeCompare(one.updated_at))
    .slice(0, watched);
  const lists = useQueries({
    queries: asked.map(({ identifier }) => {
      const path = `platform/workflows/${encodeURIComponent(identifier)}/runs?${new URLSearchParams({ subscriber_id: id, limit: String(shownRuns) })}`;
      return {
        queryKey: ['api', path],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          api<{ data: RunSummary[] }>(path, 'GET', undefined, undefined, signal),
        refetchInterval: 10000,
        retry: false,
      };
    }),
  });
  const failed = workflows.error ?? lists.find(({ error }) => error)?.error;
  const waiting = workflows.isPending || lists.some(({ isPending }) => isPending);
  const all = lists
    .flatMap(({ data }) => data?.data ?? [])
    .toSorted((one, other) => other.created_at.localeCompare(one.created_at));
  const names = new Map(known.map((row) => [row.identifier, row.definition.name]));
  return (
    <SectionCard
      title="Recent runs"
      description="Every workflow that ran for this person, newest first. Open one to see each step."
      note={
        known.length > watched
          ? `This looks at the ${watched} workflows that changed last. The activity feed has the rest.`
          : all.length > shownRuns
            ? `The latest ${shownRuns} runs are shown.`
            : undefined
      }
      link={all.length ? { label: 'Open activity', href: '/activity' } : undefined}
    >
      <div className={styles.fields}>
        <ProblemBanner
          title="Some runs did not load"
          error={failed}
          onRetry={() => {
            if (workflows.error) void workflows.refetch();
            for (const list of lists) if (list.error) void list.refetch();
          }}
        />
        <SkeletonSwap
          loading={waiting}
          label="Loading recent runs"
          skeleton={
            <>
              <SkeletonRow columns={3} />
              <SkeletonRow columns={3} />
              <SkeletonRow columns={3} />
            </>
          }
        >
          {all.length ? (
            <RunList
              label="Recent runs"
              runs={all.slice(0, shownRuns)}
              name={(run) => names.get(run.workflow_id) ?? run.workflow_id}
            />
          ) : (
            !failed && (
              <EmptyState size="compact" title="No workflow ran for this person yet">
                Trigger one with their subscriber ID and it shows up here.
              </EmptyState>
            )
          )}
        </SkeletonSwap>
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

function TopicCard({ id }: { id: string }) {
  const topics = useApi<{ data: { key: string; name: string }[] }>('topics');
  const client = useQueryClient();
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const known = topics.data?.data ?? [];
  const change = async (method: 'POST' | 'DELETE') => {
    const topic = known.find(({ key }) => key === chosen);
    if (!topic) {
      setProblem('Choose a topic first.');
      return;
    }
    setBusy(method);
    setProblem('');
    try {
      const answer = await api<{ added?: number; removed?: number }>(
        `topics/${encodeURIComponent(topic.key)}/subscriptions`,
        method,
        { subscribers: [id], context: {} },
      );
      if (method === 'POST') toast.success(`Added to ${topic.name}`);
      else if (answer.removed) toast.success(`Taken out of ${topic.name}`);
      else toast.info(`They were not in ${topic.name}`);
      await client.invalidateQueries({ queryKey: ['api', 'topics'] });
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy('');
    }
  };
  return (
    <SectionCard
      title="Topics"
      description="Add this person to a topic, or take them out. Flare can’t list the topics someone is in yet."
    >
      {topics.data && !known.length ? (
        <p className={styles.quiet}>
          There is no topic yet. <TextLink href="/topics">Create one</TextLink>
        </p>
      ) : (
        <div className={styles.fields}>
          <Field label="Topic" error={problem || (topics.error && messageOf(topics.error))}>
            <Select
              value={chosen}
              disabled={!known.length}
              onValueChange={(value) => {
                setChosen(value);
                setProblem('');
              }}
            >
              {known.map(({ key, name }) => (
                <SelectItem key={key} value={key}>
                  {name}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <div className={styles.buttons}>
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'POST'}
              disabled={busy === 'DELETE'}
              onClick={() => void change('POST')}
            >
              Add to topic
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'DELETE'}
              disabled={busy === 'POST'}
              onClick={() => void change('DELETE')}
            >
              Take out
            </Button>
          </div>
        </div>
      )}
    </SectionCard>
  );
}

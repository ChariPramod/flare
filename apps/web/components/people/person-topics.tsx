'use client';

import { X } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { messageOf } from '../audience-parts';
import { Button, IconButton } from '../ds/button';
import { SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import type { CursorPage } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { changeMembers, type MemberRow } from './change-members';
import { MembershipText } from './membership-text';
import styles from './people.module.css';
import { contextText, topicHref, type Membership } from './person';
import { usePeopleReload } from './use-people-reload';

type Topic = { id: string; key: string; name: string };
type Joined = Topic & { subscriptions: Membership[] };

export function PersonTopics({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<CursorPage<Joined>>(
    `platform/subscribers/${encodeURIComponent(id)}/topics?limit=100`,
  );
  const topics = useApi<{ data: Topic[] }>('topics');
  const reload = usePeopleReload();
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState<string>();
  const joined = query.data?.data ?? [];
  const everywhere = new Set(
    joined
      .filter(({ subscriptions }) => subscriptions.some(({ context }) => !contextText(context)))
      .map(({ key }) => key),
  );
  const open = topics.data?.data.filter(({ key }) => !everywhere.has(key)) ?? [];
  const change = async (
    topic: Topic,
    action: MemberRow['action'],
    context: Membership['context'],
  ) => {
    setBusy(`${topic.key} ${contextText(context)}`);
    setProblem(undefined);
    try {
      const { refused } = await changeMembers(topic.key, [{ subscriber_id: id, action, context }]);
      if (refused[0]) setProblem(refused[0].message.replaceAll('`', ''));
      else toast.success(`${action === 'add' ? 'Added to' : 'Taken out of'} ${topic.name}`);
      await reload();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy('');
    }
  };
  return (
    <SectionCard
      role="region"
      aria-label="Topics"
      title="Topics"
      description="They get what is triggered for these."
      note={query.data?.has_more ? 'The newest 100 topics are shown.' : undefined}
    >
      <div className={styles.fields}>
        <ProblemBanner
          title="The topics did not load"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        {problem && <ProblemBanner title="The topic was not changed" error={problem} />}
        <SkeletonSwap
          loading={query.isPending}
          label="Loading topics"
          skeleton={
            <>
              <SkeletonRow columns={1} />
              <SkeletonRow columns={1} />
            </>
          }
        >
          {joined.length ? (
            <ul aria-label="Topics" className={styles.joined}>
              {joined.flatMap((topic) =>
                topic.subscriptions.map((membership) => {
                  const scope = contextText(membership.context);
                  return (
                    <li key={`${topic.key} ${scope}`}>
                      <span className={styles.joinedWords}>
                        <TextLink variant="quiet" href={topicHref(topic.key)}>
                          {topic.name}
                        </TextLink>
                        <MembershipText {...membership} />
                      </span>
                      {writable && (
                        <IconButton
                          size="sm"
                          label={`Take out of ${topic.name}${scope && `, ${scope}`}`}
                          disabled={busy !== ''}
                          loading={busy === `${topic.key} ${scope}`}
                          onClick={() => void change(topic, 'remove', membership.context)}
                        >
                          <X size={16} aria-hidden="true" />
                        </IconButton>
                      )}
                    </li>
                  );
                }),
              )}
            </ul>
          ) : (
            query.data && <p className={styles.quiet}>They are in no topic.</p>
          )}
        </SkeletonSwap>
        {writable && topics.data && !topics.data.data.length && (
          <TextLink href="/topics">Create a topic</TextLink>
        )}
        {writable && query.data && open.length > 0 && (
          <AddTo open={open} busy={busy} onAdd={(topic) => change(topic, 'add', {})} />
        )}
      </div>
    </SectionCard>
  );
}

function AddTo({
  open,
  busy,
  onAdd,
}: {
  open: Topic[];
  busy: string;
  onAdd: (topic: Topic) => Promise<void>;
}) {
  const [chosen, setChosen] = useState('');
  const topic = open.find(({ key }) => key === chosen);
  return (
    <div className={styles.addTo}>
      <Select
        size="sm"
        aria-label="Topic to add them to"
        placeholder="Choose a topic"
        value={topic ? chosen : ''}
        onValueChange={setChosen}
      >
        {open.map(({ key, name }) => (
          <SelectItem key={key} value={key}>
            {name}
          </SelectItem>
        ))}
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={!topic || busy !== ''}
        loading={Boolean(topic) && busy === `${chosen} `}
        onClick={() => void onAdd(topic!)}
      >
        Add
      </Button>
    </div>
  );
}

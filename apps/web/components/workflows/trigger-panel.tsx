'use client';

import { useState } from 'react';
import { useApi, type Workflow } from '../../lib/api';
import type { ApiCall } from '../../lib/request-code';
import { requestCode } from '../../lib/request-code';
import { consoleHref, useApiAddress } from '../api-request';
import { CodeSamples } from '../code-samples';
import { Connections } from '../connections';
import { PageColumns, SectionCard } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import { TextLink } from '../ds/text-link';
import { topicsPath } from '../people/topics';
import { PayloadCard } from './payload-card';
import type { Fix } from './readiness';
import { ReadinessCard } from './readiness-card';
import { samplePayload } from './steps';
import { bulkCall, triggerCall } from './trigger-code';
import styles from './trigger-panel.module.css';

type Audience = 'person' | 'new' | 'topic' | 'many';
type Topic = { key: string; name: string };

const about: Record<Audience, string> = {
  person: 'Someone you already saved as a subscriber, by your own ID for them.',
  new: 'Send the profile with the trigger. Flare saves the person, or updates them.',
  topic: 'Everyone who follows the topic at that moment, one run for each person.',
  many: 'Up to 100 triggers in one request, each with its own person and payload.',
};

function TriggerCode({ id, workflow }: { id: string; workflow: Workflow }) {
  const address = useApiAddress();
  const people = useApi<{ subscriber_id: string }[] | { data: { subscriber_id: string }[] }>(
    'subscribers',
  );
  const topics = useApi<{ data: Topic[] }>(`${topicsPath}?limit=100`);
  const [audience, setAudience] = useState<Audience>('person');
  const [topic, setTopic] = useState<string>();
  const known = Array.isArray(people.data) ? people.data : (people.data?.data ?? []);
  const [first = 'user_123', second = 'user_456'] = known.map((row) => row.subscriber_id);
  const topicKeys = topics.data?.data ?? [];
  const topicKey = topic ?? topicKeys[0]?.key ?? 'your-topic';
  const payload = samplePayload(workflow.payloadSchema);
  const calls: Record<Audience, () => ApiCall> = {
    person: () => triggerCall({ name: id, to: first, payload }),
    new: () =>
      triggerCall({
        name: id,
        to: {
          subscriberId: 'user_123',
          email: 'awa@example.com',
          firstName: 'Awa',
          locale: 'fr_FR',
        },
        payload,
      }),
    topic: () => triggerCall({ name: id, to: { type: 'Topic', topicKey }, payload }),
    many: () =>
      bulkCall([
        { name: id, to: first, payload },
        { name: id, to: second, payload },
      ]),
  };
  const call = calls[audience]();
  return (
    <SectionCard
      title="Trigger it from your code"
      description="The payload below is a sample made from your schema."
      note={
        <span className={styles.after}>
          The answer holds a <code>transactionId</code>. Keep it to find the runs, or to cancel
          them.
        </span>
      }
      link={{ label: 'Try it in the API console', href: consoleHref(call) }}
      data-tour="workflows-code"
    >
      <div className={styles.code}>
        <Segmented
          size="sm"
          label="Who gets it"
          value={audience}
          onValueChange={(next) => setAudience(next as Audience)}
        >
          <Segment value="person">Person</Segment>
          <Segment value="new">New person</Segment>
          <Segment value="topic">Topic</Segment>
          <Segment value="many">Several</Segment>
        </Segmented>
        <p className={styles.about}>{about[audience]}</p>
        {audience === 'topic' &&
          (topicKeys.length ? (
            <Select
              aria-label="Topic"
              size="sm"
              className={styles.topic}
              value={topicKey}
              onValueChange={setTopic}
            >
              {topicKeys.map(({ key, name }) => (
                <SelectItem key={key} value={key} hint={key}>
                  {name}
                </SelectItem>
              ))}
            </Select>
          ) : (
            topics.isSuccess && (
              <p className={styles.about}>
                There is no topic yet. <TextLink href="/topics">Create a topic</TextLink>
              </p>
            )
          ))}
        <CodeSamples samples={requestCode(call, address)} className={styles.samples} />
      </div>
    </SectionCard>
  );
}

export function TriggerPanel({
  id,
  workflow,
  revision,
  onEdit,
  onTab,
}: {
  id: string;
  workflow: Workflow;
  revision: number;
  onEdit: (stepId: string) => void;
  onTab: (tab: string) => void;
}) {
  const fix = ({ step, tab }: Fix) => (step ? onEdit(step) : onTab(tab ?? 'steps'));
  return (
    <PageColumns
      asideLabel="Payload"
      aside={<PayloadCard workflow={workflow} onEdit={onEdit} onSchema={() => onTab('settings')} />}
    >
      <ReadinessCard id={id} workflow={workflow} revision={revision} onFix={fix} />
      <TriggerCode id={id} workflow={workflow} />
      <Connections kind="workflow" id={id} missing={{ log: null }} />
    </PageColumns>
  );
}

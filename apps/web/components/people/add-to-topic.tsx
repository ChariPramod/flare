'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormDialog, people } from '../audience-parts';
import { TextLink } from '../ds/text-link';
import { Field } from '../ds/text-field';
import { toast } from '../ds/toast';
import { changeMembers } from './change-members';
import { everyPerson } from './every-person';
import type { Chosen } from './people-table';
import styles from './people.module.css';
import { topicHref, type Person } from './person';
import { RefusedRows, type Refused } from './refused-rows';
import { TopicPicker, type Topic } from './topics';
import { usePeopleReload } from './use-people-reload';

export type Picked = Chosen<Person> & { filter: Record<string, string>; clear: () => void };

export function AddToTopic({
  picked,
  open,
  close,
}: {
  picked?: Picked;
  open: boolean;
  close: () => void;
}) {
  const router = useRouter();
  const reload = usePeopleReload();
  const [topic, setTopic] = useState<Topic>();
  const [checked, setChecked] = useState(false);
  const [refused, setRefused] = useState<Refused[]>([]);
  const count = people(picked?.count ?? 0);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setTopic(undefined);
        setChecked(false);
        setRefused([]);
        close();
      }}
      title={`Add ${count} to a topic`}
      description="One trigger for the topic then starts a run for each of them."
      submitLabel={`Add ${count}`}
      submit={() => {
        setChecked(true);
        if (!topic || !picked) return;
        return (async () => {
          const chosen = picked.all
            ? await everyPerson<Person>('platform/subscribers', picked.filter)
            : picked.rows;
          const answer = await changeMembers(
            topic.key,
            chosen.map(({ subscriber_id }) => ({ subscriber_id, action: 'add', context: {} })),
          );
          await reload();
          if (answer.added || answer.updated)
            toast.success(
              [
                answer.added && `${people(answer.added)} added`,
                answer.updated && `${people(answer.updated)} already in it`,
              ]
                .filter(Boolean)
                .join(', '),
              {
                action: {
                  label: 'Open the topic',
                  onClick: () => router.push(topicHref(topic.key)),
                },
              },
            );
          setRefused(answer.refused);
          if (answer.refused.length)
            throw new Error(`${people(answer.refused.length)} could not be added.`);
          picked.clear();
        })();
      }}
    >
      <Field label="Topic" error={checked && !topic && 'Choose a topic.'}>
        <TopicPicker
          label="Topic"
          placeholder="Choose a topic"
          chosen={topic}
          onChoose={setTopic}
        />
      </Field>
      <p className={styles.quiet}>
        No topic yet? <TextLink href="/topics">Create one first</TextLink>
      </p>
      <RefusedRows rows={refused} />
    </FormDialog>
  );
}

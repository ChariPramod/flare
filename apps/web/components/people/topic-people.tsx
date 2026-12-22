'use client';

import { useState } from 'react';
import { FormDialog, people } from '../audience-parts';
import { Segment, Segmented } from '../ds/segmented';
import { TagInput } from '../ds/tag-input';
import { Field } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { toast } from '../ds/toast';
import { writeRules, type Rules } from '../workflows/condition';
import { changeMembers } from './change-members';
import { isComplete, OptionalCondition } from './optional-condition';
import styles from './people.module.css';
import { readObject } from './person';
import { RefusedRows, type Refused } from './refused-rows';
import { usePeopleReload } from './use-people-reload';

const largestAdd = 1000;
const idProblem = (value: string) =>
  /^\S{1,128}$/.test(value) ? null : 'An ID has no spaces and up to 128 characters.';

export function TopicPeople({
  topic,
  open,
  close,
}: {
  topic: { key: string; name: string };
  open: boolean;
  close: () => void;
}) {
  const reload = usePeopleReload();
  const [mode, setMode] = useState<'add' | 'remove'>('add');
  const [ids, setIds] = useState<string[]>([]);
  const [context, setContext] = useState('');
  const [rules, setRules] = useState<Rules | null>(null);
  const [refused, setRefused] = useState<Refused[]>([]);
  const [checked, setChecked] = useState(false);
  const adding = mode === 'add';
  const scope = readObject(context);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setMode('add');
        setIds([]);
        setContext('');
        setRules(null);
        setRefused([]);
        setChecked(false);
        close();
      }}
      title={`People in ${topic.name}`}
      description={
        adding
          ? 'They get a run of their own each time a workflow is triggered for this topic.'
          : 'They no longer get what is triggered for this topic.'
      }
      submitLabel={`${adding ? 'Add' : 'Take out'} ${ids.length ? people(ids.length) : 'people'}`}
      submit={() => {
        setChecked(true);
        if (!ids.length || !scope || (adding && !isComplete(rules))) return;
        return (async () => {
          setRefused([]);
          const answer = await changeMembers(
            topic.key,
            ids.map((id) => ({
              subscriber_id: id,
              action: mode,
              context: scope,
              ...(adding && rules && { condition: writeRules(rules) }),
            })),
          );
          await reload();
          const { added, updated, removed } = answer;
          const changed = adding
            ? [added && `${people(added)} added`, updated && `${people(updated)} already in it`]
            : [removed && `${people(removed)} taken out`];
          const summary = changed.filter(Boolean).join(', ');
          if (summary) toast.success(summary);
          if (!answer.refused.length) return;
          setRefused(answer.refused);
          setIds(answer.refused.map(({ id }) => id));
          setChecked(false);
          throw new Error(
            `${people(answer.refused.length)} could not be ${adding ? 'added' : 'taken out'}. The reasons are above.`,
          );
        })();
      }}
    >
      <Segmented
        label="What to do"
        block
        value={mode}
        onValueChange={(value) => {
          setMode(value as typeof mode);
          setRefused([]);
        }}
      >
        <Segment value="add">Add people</Segment>
        <Segment value="remove">Take people out</Segment>
      </Segmented>
      <Field
        label="Subscriber IDs"
        error={checked && !ids.length && 'Enter at least one ID.'}
        help="Press Enter after each ID, or paste a list."
      >
        <TagInput
          label="Subscriber IDs"
          placeholder="user_123"
          values={ids}
          max={largestAdd}
          validate={idProblem}
          onValuesChange={setIds}
        />
      </Field>
      <RefusedRows rows={refused} />
      <Field
        label="Context"
        optional
        error={checked && !scope && 'Write a JSON object, for example {"project": "apollo"}.'}
        help={
          adding
            ? 'Only triggers with the same context reach them.'
            : 'Takes out the subscription with exactly this context.'
        }
      >
        <Textarea
          className={styles.rows}
          rows={2}
          spellCheck={false}
          placeholder='{"project": "apollo"}'
          value={context}
          onChange={(event) => setContext(event.target.value)}
        />
      </Field>
      {adding && (
        <OptionalCondition
          label="Only when a condition is true"
          description="Checked on each trigger, for each person."
          value={rules}
          problem={checked && !isComplete(rules) ? 'Choose the value to check.' : undefined}
          onChange={setRules}
        />
      )}
    </FormDialog>
  );
}

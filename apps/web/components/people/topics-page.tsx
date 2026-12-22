'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { day, FormDialog, people } from '../audience-parts';
import { Button } from '../ds/button';
import { RowActions, TableNumber, TableTitle } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { TagInput } from '../ds/tag-input';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { toast } from '../ds/toast';
import { ListTable, type ListColumn } from '../sending-list';
import { Quiet, ReadOnly } from '../sending-parts';
import { writeRules, type Rules } from '../workflows/condition';
import { isComplete, OptionalCondition } from './optional-condition';
import styles from './people.module.css';
import { slugOf } from './slug';

type Topic = { id: string; key: string; name: string; subscribers: number; created_at: string };
const largestAdd = 1000;
const idProblem = (value: string) =>
  /^\S{1,255}$/.test(value) ? null : 'An ID has no spaces and up to 255 characters.';

export function Topics({ writable }: { writable: boolean }) {
  const query = useApi<{ data: Topic[] }>('topics');
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState<Topic>();
  const [managing, setManaging] = useState(false);
  const columns: ListColumn<Topic>[] = [
    {
      id: 'name',
      header: 'Topic',
      sortable: true,
      read: (row) => row.name,
      cell: (row) => (
        <TableTitle
          title={<span title={row.name}>{row.name}</span>}
          detail={<span className={styles.mono}>{row.key}</span>}
        />
      ),
    },
    {
      id: 'subscribers',
      header: 'Subscriptions',
      kind: 'number',
      width: 140,
      sortable: true,
      read: (row) => row.subscribers,
      cell: (row) => <TableNumber value={row.subscribers} />,
    },
    {
      id: 'created_at',
      header: 'Created',
      width: 132,
      sortable: true,
      firstSort: 'descending',
      read: (row) => Date.parse(row.created_at),
      cell: (row) => <time dateTime={row.created_at}>{day(row.created_at)}</time>,
    },
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 148,
            cell: (row: Topic) => (
              <RowActions>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Change people in ${row.name}`}
                  onClick={() => {
                    setChosen(row);
                    setManaging(true);
                  }}
                >
                  Change people
                </Button>
              </RowActions>
            ),
          },
        ]
      : []),
  ];
  return (
    <PageBody>
      <PageHeader
        title="Topics"
        description="Groups of people you reach with one trigger, such as everyone who follows a project."
        primary={
          writable
            ? {
                label: 'Create topic',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setCreating(true),
              }
            : undefined
        }
      />
      {!writable && (
        <ReadOnly>
          You can see the topics. Changing them needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <ListTable
        label="Topics"
        noun="topics"
        lines={2}
        query={query}
        rows={query.data?.data}
        columns={columns}
        rowId={(row) => row.id}
        rowName={(row) => row.name}
        firstSort={{ column: 'created_at', direction: 'descending' }}
        searchLabel="Search topics"
        searchText={(row) => `${row.name} ${row.key}`}
        empty={
          <EmptyState
            headingLevel={2}
            picture={<EmptyPicture name="contacts" />}
            title="No topic yet"
            action={
              writable && (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
                  Create a topic
                </Button>
              )
            }
          >
            Put people in a topic, then trigger a workflow for the topic. Everyone in it gets their
            own run.
          </EmptyState>
        }
      />
      {Boolean(query.data?.data.length) && (
        <Quiet>
          The same person counts once for each context they subscribed with. Flare can’t list the
          people in a topic yet.
        </Quiet>
      )}
      <CreateTopic open={creating} close={() => setCreating(false)} />
      {chosen && (
        <TopicPeople
          key={chosen.key}
          topic={chosen}
          open={managing}
          close={() => setManaging(false)}
        />
      )}
    </PageBody>
  );
}

const useReload = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['api', 'topics'] });
};

function CreateTopic({ open, close }: { open: boolean; close: () => void }) {
  const reload = useReload();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [checked, setChecked] = useState(false);
  const keyProblem = /^[a-zA-Z0-9_-]{1,120}$/.test(key)
    ? undefined
    : 'Use letters, numbers, dashes or underscores.';
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setName('');
        setKey('');
        setChecked(false);
        close();
      }}
      title="Create topic"
      description="Your product triggers a workflow for the key, and Flare finds the people."
      submitLabel="Create topic"
      submit={() => {
        setChecked(true);
        if (!name.trim() || keyProblem) return;
        return (async () => {
          await api('topics', 'POST', { key, name: name.trim() });
          await reload();
          toast.success('Topic created');
        })();
      }}
    >
      <Field label="Name" error={checked && !name.trim() && 'Enter a name.'}>
        <Input
          autoComplete="off"
          maxLength={120}
          placeholder="Release notes"
          value={name}
          onChange={(event) => {
            if (key === slugOf(name)) setKey(slugOf(event.target.value));
            setName(event.target.value);
          }}
        />
      </Field>
      <Field label="Key" error={checked && keyProblem} help="It can’t change later.">
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

function readContext(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function TopicPeople({ topic, open, close }: { topic: Topic; open: boolean; close: () => void }) {
  const reload = useReload();
  const [mode, setMode] = useState<'add' | 'remove'>('add');
  const [ids, setIds] = useState<string[]>([]);
  const [context, setContext] = useState('');
  const [rules, setRules] = useState<Rules | null>(null);
  const [checked, setChecked] = useState(false);
  const adding = mode === 'add';
  const scope = readContext(context);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setIds([]);
        setContext('');
        setRules(null);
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
          const answer = await api<{ added?: number; removed?: number }>(
            `topics/${encodeURIComponent(topic.key)}/subscriptions`,
            adding ? 'POST' : 'DELETE',
            {
              subscribers: ids,
              context: scope,
              ...(adding && rules && { condition: writeRules(rules) }),
            },
          );
          await reload();
          const count = (adding ? answer.added : answer.removed) ?? 0;
          if (adding) toast.success(`${people(ids.length)} added to ${topic.name}`);
          else if (count) toast.success(`${people(count)} taken out of ${topic.name}`);
          else toast.info(`None of them were in ${topic.name} with this context`);
        })();
      }}
    >
      <Segmented
        label="What to do"
        block
        value={mode}
        onValueChange={(value) => setMode(value as typeof mode)}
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

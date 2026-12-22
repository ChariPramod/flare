'use client';

import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { day, FormDialog } from '../audience-parts';
import { Button } from '../ds/button';
import { TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import { ReadOnly } from '../sending-parts';
import { CursorTable } from './people-table';
import styles from './people.module.css';
import { topicHref } from './person';
import { slugOf } from './slug';
import { TopicDetail } from './topic-detail';
import { topicsPath, type Topic } from './topics';
import { usePeopleReload } from './use-people-reload';

const columns: TableColumn<Topic>[] = [
  {
    id: 'name',
    header: 'Topic',
    cell: (row) => (
      <TableTitle
        title={<span title={row.name}>{row.name}</span>}
        detail={<span className={styles.mono}>{row.key}</span>}
      />
    ),
  },
  {
    id: 'subscribers',
    header: 'People',
    kind: 'number',
    width: 140,
    cell: (row) => <TableNumber value={row.subscribers} />,
  },
  {
    id: 'created_at',
    header: 'Created',
    width: 132,
    cell: (row) => <time dateTime={row.created_at}>{day(row.created_at)}</time>,
  },
];

export function Topics({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <TopicDetail key={id} id={id} writable={writable} />
  ) : (
    <TopicList writable={writable} />
  );
}

function TopicList({ writable }: { writable: boolean }) {
  const [creating, setCreating] = useState(false);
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
          You can see the topics and who is in them. Changing them needs the editor, admin or owner
          role.
        </ReadOnly>
      )}
      <CursorTable<Topic>
        tour="topics-list"
        label="Topics"
        noun="topics"
        path={topicsPath}
        include="total"
        columns={columns}
        rowName={(row) => row.name}
        rowHref={(row) => topicHref(row.key)}
        searchLabel="Search topics"
        noMatch={{
          title: 'No topic matches',
          text: 'The search looks at the name and the key.',
          clear: 'Show all topics',
        }}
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
      <CreateTopic open={creating} close={() => setCreating(false)} />
    </PageBody>
  );
}

function CreateTopic({ open, close }: { open: boolean; close: () => void }) {
  const router = useRouter();
  const reload = usePeopleReload();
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
          router.push(topicHref(key));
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

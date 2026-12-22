'use client';

import { Pencil, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useApi, type Session } from '../../lib/api';
import { day, FormDialog, people } from '../audience-parts';
import { BulkAction } from '../ds/bulk-bar';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { CopyButton } from '../ds/copy-button';
import type { TableColumn } from '../ds/data-table';
import { ConfirmDialog } from '../ds/dialog';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, NotFound, ReadOnly } from '../sending-parts';
import { curlCode } from '../workflows/trigger-code';
import { changeMembers } from './change-members';
import { MembershipText } from './membership-text';
import {
  emailColumn,
  PeopleTable,
  personColumn,
  type Chosen,
  type PeoplePage,
} from './people-table';
import styles from './people.module.css';
import { contextText, type Member } from './person';
import { TopicPeople } from './topic-people';
import { usePeopleReload } from './use-people-reload';

export type Topic = {
  id: string;
  key: string;
  name: string;
  subscribers: number;
  created_at: string;
};
type Task = 'people' | 'rename' | 'delete' | 'take-out';

const back = { label: 'Topics', href: '/topics' };
const gone = new Error('It may have been deleted, or it belongs to another environment.');
const plain = ({ context, condition }: Member['subscriptions'][number]) =>
  !contextText(context) && !condition;

const columns: TableColumn<Member>[] = [
  personColumn,
  emailColumn,
  {
    id: 'subscriptions',
    header: 'Reached when',
    width: 320,
    cell: ({ subscriptions }) =>
      subscriptions.every(plain) ? (
        'No context is sent'
      ) : (
        <span className={styles.membership}>
          {subscriptions.slice(0, 2).map((membership) => (
            <span key={contextText(membership.context)}>
              {plain(membership) ? 'No context is sent' : <MembershipText {...membership} inline />}
            </span>
          ))}
          {subscriptions.length > 2 && <span>and {subscriptions.length - 2} more</span>}
        </span>
      ),
  },
];

const membersPath = (key: string) => `platform/topics/${encodeURIComponent(key)}/subscribers`;

async function everyMember(key: string, search: string) {
  const found: Member[] = [];
  for (let after = ''; ;) {
    const page = await api<PeoplePage<Member>>(
      `${membersPath(key)}?${new URLSearchParams({ limit: '100', ...(search && { search }), ...(after && { after }) })}`,
    );
    found.push(...page.data);
    if (!page.has_more || !page.data.length) return found;
    after = page.data.at(-1)!.id;
  }
}

export function TopicDetail({ id, writable }: { id: string; writable: boolean }) {
  const router = useRouter();
  const reload = usePeopleReload();
  const query = useApi<{ data: Topic[] }>('topics');
  const [task, setTask] = useState<Task>();
  const [leaving, setLeaving] = useState<Chosen<Member> & { search: string; clear: () => void }>();
  const topic = query.data?.data.find(({ key }) => key === id);
  if (query.isPending) return <DetailSkeleton aside={false} label="Loading this topic" />;
  if (!topic)
    return (
      <PageBody>
        <PageHeader title="Topic" back={back} />
        <NotFound
          title={query.data ? 'There is no topic with this key' : 'This topic could not be loaded'}
          error={query.error ?? gone}
          back={{ label: 'See all topics', href: '/topics' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const { key, name } = topic;
  const close = () => setTask(undefined);
  const takeOut = async () => {
    const chosen = leaving!.all ? await everyMember(key, leaving!.search) : leaving!.rows;
    const { refused } = await changeMembers(
      key,
      chosen.flatMap(({ subscriber_id, subscriptions }) =>
        subscriptions.map(({ context }) => ({ subscriber_id, action: 'remove', context })),
      ),
    );
    leaving!.clear();
    if (refused.length)
      toast.info(`${people(refused.length)} could not be taken out`, {
        description: refused[0]!.message.replaceAll('`', ''),
      });
    else toast.success(`${people(chosen.length)} taken out of ${name}`);
    await reload();
  };
  return (
    <PageBody>
      <PageHeader
        back={back}
        title={name}
        description={
          <span className={styles.keyLine}>
            <code className={styles.mono}>{key}</code>
            <CopyButton value={key} label="Copy the key" size="xs" />
            <span>Created {day(topic.created_at)}</span>
          </span>
        }
        primary={
          writable
            ? {
                label: 'Add people',
                icon: <UserPlus size={16} aria-hidden="true" />,
                onSelect: () => setTask('people'),
              }
            : undefined
        }
        actions={
          writable
            ? [
                {
                  label: 'Rename',
                  icon: <Pencil size={16} aria-hidden="true" />,
                  onSelect: () => setTask('rename'),
                },
                {
                  label: 'Delete topic',
                  icon: <Trash2 size={16} aria-hidden="true" />,
                  danger: true,
                  onSelect: () => setTask('delete'),
                },
              ]
            : []
        }
      />
      <PageTrail items={[{ label: name }]} />
      {!writable && (
        <ReadOnly>
          You can see who is in this topic. Changing it needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <PeopleTable
        label="People in this topic"
        path={membersPath(key)}
        columns={columns}
        nothingFound="Nobody in this topic has this name, ID, email address or phone number."
        bulkActions={
          writable
            ? (chosen, clear) => (
                <BulkAction
                  icon={<UserMinus size={16} aria-hidden="true" />}
                  onClick={() => {
                    const search = new URLSearchParams(location.search).get('q') ?? '';
                    setLeaving({ ...chosen, search, clear });
                    setTask('take-out');
                  }}
                >
                  Take out
                </BulkAction>
              )
            : undefined
        }
        empty={
          <EmptyState
            headingLevel={2}
            picture={<EmptyPicture name="contacts" />}
            title="Nobody is in this topic yet"
            action={
              writable && (
                <Button size="sm" variant="primary" onClick={() => setTask('people')}>
                  Add people
                </Button>
              )
            }
          >
            Add the people who want it. Each trigger for the topic then starts one run for each of
            them.
          </EmptyState>
        }
      />
      <Reach topic={key} />
      <TopicPeople topic={topic} open={task === 'people'} close={close} />
      <Rename topic={topic} open={task === 'rename'} close={close} />
      <ConfirmDialog
        open={task === 'delete'}
        onOpenChange={(open) => !open && close()}
        title={`Delete ${name}?`}
        description="Everyone in it is taken out, and a trigger for its key then reaches nobody. The people themselves stay."
        confirmLabel="Delete topic"
        onConfirm={async () => {
          await api(`platform/workflow-topics/${encodeURIComponent(key)}`, 'DELETE');
          await reload('none');
          toast.success(`${name} deleted`);
          router.push('/topics');
        }}
      />
      <ConfirmDialog
        open={task === 'take-out'}
        onOpenChange={(open) => !open && close()}
        icon={<UserMinus size={18} aria-hidden="true" />}
        title={`Take ${people(leaving?.count ?? 0)} out of ${name}?`}
        description="They no longer get what is triggered for this topic, whatever the context. Their profiles stay."
        confirmLabel="Take out"
        onConfirm={takeOut}
      />
    </PageBody>
  );
}

function Reach({ topic }: { topic: string }) {
  const identity = useApi<{ api_url: string }>('platform/me');
  const session = useApi<Session>('session');
  if (!session.data) return null;
  const code = curlCode(
    { name: 'your-workflow', to: { type: 'Topic', topicKey: topic }, payload: {} },
    session.data.principal.environmentId,
  );
  return (
    <SectionCard
      title="Reach this topic from your code"
      description="Send a context too, and only the people who joined with exactly that context are reached."
    >
      <CodeBlock
        language="cURL"
        code={identity.data ? code.replace('$FLARE_API_URL', identity.data.api_url) : code}
      />
    </SectionCard>
  );
}

function Rename({ topic, open, close }: { topic: Topic; open: boolean; close: () => void }) {
  const reload = usePeopleReload();
  const [problem, setProblem] = useState('');
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setProblem('');
        close();
      }}
      title="Rename topic"
      description="The key stays the same, so your triggers keep working."
      submitLabel="Save name"
      submit={(form) => {
        const name = String(form.get('name')).trim();
        setProblem(name ? '' : 'Enter a name.');
        if (!name) return;
        return (async () => {
          await api(`platform/workflow-topics/${encodeURIComponent(topic.key)}`, 'PATCH', { name });
          await reload();
          toast.success('Topic renamed');
        })();
      }}
    >
      <Field label="Name" error={problem}>
        <Input name="name" autoComplete="off" maxLength={120} defaultValue={topic.name} />
      </Field>
    </FormDialog>
  );
}

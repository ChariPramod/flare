'use client';

import { Plus, Upload } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { day } from '../audience-parts';
import { Badge } from '../ds/badge';
import { Button } from '../ds/button';
import type { TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { writeAddress } from '../sending-list';
import { ReadOnly } from '../sending-parts';
import { kindName } from '../workflows/steps';
import { emailColumn, nobody, PeopleTable, personColumn } from './people-table';
import styles from './people.module.css';
import { personHref, turnedOff, type Person } from './person';
import { allChannels } from './preference-grid';
import { SubscriberDetail } from './subscriber-detail';
import { AddManyDialog, SubscriberDialog } from './subscriber-form';

const columns: TableColumn<Person>[] = [
  personColumn,
  emailColumn,
  { id: 'phone', header: 'Phone', width: 150, cell: ({ phone }) => phone || nobody },
  {
    id: 'turned_off',
    header: 'Turned off',
    width: 180,
    cell: (row) => {
      const channels = turnedOff(row);
      return channels.length ? (
        <span className={styles.badges} title={channels.map(kindName).join(', ')}>
          {channels.slice(0, 2).map((channel) => (
            <Badge key={channel} tone="amber">
              {kindName(channel)}
            </Badge>
          ))}
          {channels.length > 2 && <Badge>+{channels.length - 2}</Badge>}
        </span>
      ) : (
        nobody
      );
    },
  },
  {
    id: 'created_at',
    header: 'Added',
    width: 110,
    cell: (row) => <time dateTime={row.created_at}>{day(row.created_at)}</time>,
  },
];
const any = 'any';

export function Subscribers({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <SubscriberDetail id={id} writable={writable} />
  ) : (
    <SubscriberList writable={writable} />
  );
}

function Filters() {
  const params = useSearchParams();
  const topic = params.get('topic') ?? '';
  const off = params.get('off') ?? '';
  const topics = useApi<{ data: { key: string; name: string }[] }>('topics');
  const known = topics.data?.data ?? [];
  const change = (name: string, value: string) =>
    writeAddress('', { [name]: value === any ? '' : value, page: '', after: '', before: '' });
  return (
    <>
      <Select
        size="sm"
        aria-label="Topic"
        className={styles.pick}
        value={topic || any}
        onValueChange={(value) => change('topic', value)}
      >
        <SelectItem value={any}>Topic: any</SelectItem>
        {topic && !known.some(({ key }) => key === topic) && (
          <SelectItem value={topic}>{topic}</SelectItem>
        )}
        {known.map(({ key, name }) => (
          <SelectItem key={key} value={key}>
            {name}
          </SelectItem>
        ))}
      </Select>
      <Select
        size="sm"
        aria-label="Turned off"
        className={styles.pick}
        value={off || any}
        onValueChange={(value) => change('off', value)}
      >
        <SelectItem value={any}>Opt-outs: any</SelectItem>
        {allChannels.map((channel) => (
          <SelectItem key={channel} value={channel}>
            {`Turned ${kindName(channel)} off`}
          </SelectItem>
        ))}
      </Select>
    </>
  );
}

function SubscriberList({ writable }: { writable: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const topic = params.get('topic') ?? '';
  const off = params.get('off') ?? '';
  const [adding, setAdding] = useState(false);
  const [many, setMany] = useState(false);
  const add = {
    label: 'Add subscriber',
    icon: <Plus size={16} />,
    onSelect: () => setAdding(true),
  };
  return (
    <PageBody>
      <PageHeader
        title="Subscribers"
        description="The people your workflows write to, by the ID your product knows them by."
        primary={writable ? add : undefined}
        actions={
          writable
            ? [{ label: 'Add many', icon: <Upload size={16} />, onSelect: () => setMany(true) }]
            : []
        }
      />
      {!writable && (
        <ReadOnly>
          You can look people up. Adding or changing one needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <PeopleTable
        label="Subscribers"
        path="platform/subscribers"
        filters={{ ...(topic && { topic }), ...(off && { turned_off: off }) }}
        controls={<Filters />}
        columns={columns}
        onClearFilters={() => writeAddress('', { topic: '', off: '' })}
        nothingFound={
          off
            ? 'This finds people who turned the channel off for every workflow. A choice for one workflow is on their own page.'
            : 'The search looks at the name, the ID, the email address and the phone number.'
        }
        empty={
          <EmptyState
            headingLevel={2}
            picture={<EmptyPicture name="contacts" />}
            title="Nobody here yet"
            action={
              writable && (
                <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                  Add the first person
                </Button>
              )
            }
          >
            Triggering a workflow for a new person adds them on its own. You can also add people
            here first.
          </EmptyState>
        }
      />
      <SubscriberDialog
        open={adding}
        close={() => setAdding(false)}
        done={(added) => router.push(personHref(added))}
      />
      <AddManyDialog open={many} close={() => setMany(false)} />
    </PageBody>
  );
}

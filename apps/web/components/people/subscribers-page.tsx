'use client';

import { Code, Layers, Plus, Upload } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { connectedFilter } from '../../lib/connections';
import { ApiRequestDialog } from '../api-request';
import { day } from '../audience-parts';
import { ConnectedFilters } from '../connected-filters';
import { Badge } from '../ds/badge';
import { BulkAction } from '../ds/bulk-bar';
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
import { AddToTopic, type Picked } from './add-to-topic';
import { emailColumn, nobody, PeopleTable, personColumn } from './people-table';
import styles from './people.module.css';
import { personHref, turnedOff, type Person } from './person';
import { allChannels } from './preference-grid';
import { SubscriberDetail } from './subscriber-detail';
import { AddManyDialog, SubscriberDialog } from './subscriber-form';
import { TopicPicker, useTopic } from './topics';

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
  const { topic: known } = useTopic(topic);
  const change = (name: string, value: string) =>
    writeAddress('', { [name]: value === any ? '' : value, page: '', after: '', before: '' });
  return (
    <>
      <TopicPicker
        size="sm"
        label="Topic"
        first="Topic: any"
        chosen={topic ? { key: topic, name: known?.name ?? topic } : undefined}
        onChoose={(next) => change('topic', next?.key ?? '')}
      />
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
      <ConnectedFilters
        filter={connectedFilter(params, ['workflow'])}
        kinds={{ workflow: 'workflow' }}
        onRemove={(key) => change(key, '')}
      />
    </>
  );
}

function SubscriberList({ writable }: { writable: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const topic = params.get('topic') ?? '';
  const off = params.get('off') ?? '';
  const workflow = params.get('workflow') ?? '';
  const [adding, setAdding] = useState(false);
  const [many, setMany] = useState(false);
  const [code, setCode] = useState(false);
  const [joining, setJoining] = useState(false);
  const [picked, setPicked] = useState<Picked>();
  const filter = {
    ...(topic && { topic }),
    ...(off && { turned_off: off }),
    ...(workflow && { workflow }),
  };
  const search = params.get('q') ?? '';
  const add = {
    label: 'Add subscriber',
    icon: <Plus size={16} />,
    onSelect: () => setAdding(true),
  };
  return (
    <PageBody>
      <PageHeader
        data-tour="subscribers-head"
        title="Subscribers"
        description="The people your workflows write to, by the ID your product knows them by."
        primary={writable ? add : undefined}
        actions={[
          ...(writable
            ? [{ label: 'Add many', icon: <Upload size={16} />, onSelect: () => setMany(true) }]
            : []),
          { label: 'API request', icon: <Code size={16} />, onSelect: () => setCode(true) },
        ]}
      />
      {!writable && (
        <ReadOnly>
          You can look people up. Adding or changing one needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <PeopleTable
        tour="subscribers-list"
        label="Subscribers"
        path="platform/subscribers"
        filters={filter}
        controls={<Filters />}
        columns={columns}
        bulkActions={
          writable
            ? (chosen, clear) => (
                <BulkAction
                  icon={<Layers size={16} aria-hidden="true" />}
                  onClick={() => {
                    setPicked({
                      ...chosen,
                      clear,
                      filter: { ...filter, ...(search && { search }) },
                    });
                    setJoining(true);
                  }}
                >
                  Add to a topic
                </BulkAction>
              )
            : undefined
        }
        onClearFilters={() => writeAddress('', { topic: '', off: '', workflow: '' })}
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
      <AddToTopic picked={picked} open={joining} close={() => setJoining(false)} />
      <ApiRequestDialog
        open={code}
        onOpenChange={setCode}
        title="Read this list with the API"
        description="The filters and the search of this page are in the request. Read further with after and the ID of the last person."
        call={{ path: '/subscribers', query: { ...filter, search, limit: 25 } }}
      />
    </PageBody>
  );
}

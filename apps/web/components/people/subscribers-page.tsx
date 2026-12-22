'use client';

import { Plus, Upload } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { day } from '../audience-parts';
import { Avatar } from '../ds/avatar';
import { Button } from '../ds/button';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { readPage, useTyped, writeAddress } from '../sending-list';
import { ReadOnly } from '../sending-parts';
import { PagedTable, pageSize } from './paged-table';
import styles from './people.module.css';
import { SubscriberDetail } from './subscriber-detail';
import {
  AddManyDialog,
  SubscriberDialog,
  subscriberHref,
  subscriberName,
  type Subscriber,
} from './subscriber-form';

const quiet = <span className={styles.none}>–</span>;

const columns: TableColumn<Subscriber>[] = [
  {
    id: 'person',
    header: 'Person',
    cell: (row) => (
      <TableTitle
        leading={<Avatar name={subscriberName(row)} decorative />}
        title={<span title={subscriberName(row)}>{subscriberName(row)}</span>}
        detail={<span className={styles.mono}>{row.subscriber_id}</span>}
      />
    ),
  },
  {
    id: 'email',
    header: 'Email',
    width: 260,
    cell: ({ profile }) => profile.email || quiet,
  },
  { id: 'locale', header: 'Language', width: 110, cell: ({ profile }) => profile.locale || quiet },
  {
    id: 'timezone',
    header: 'Time zone',
    width: 170,
    cell: ({ profile }) => profile.timezone || quiet,
  },
  {
    id: 'created_at',
    header: 'Added',
    width: 120,
    cell: (row) => <time dateTime={row.created_at}>{day(row.created_at)}</time>,
  },
];

export function Subscribers({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <SubscriberDetail id={id} writable={writable} />
  ) : (
    <SubscriberList writable={writable} />
  );
}

function SubscriberList({ writable }: { writable: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const search = params.get('q') ?? '';
  const page = readPage(params.get('page') ?? '');
  const query = useApi<{ data: Subscriber[] }>(
    `subscribers?${new URLSearchParams({
      limit: String(pageSize),
      page: String(page),
      ...(search && { q: search }),
    })}`,
    undefined,
    true,
  );
  const [text, type] = useTyped(search, (q) => writeAddress('', { q, page: '' }));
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
      <PagedTable
        label="Subscribers"
        noun="people"
        query={query}
        page={page}
        place={`${search}/${page}`}
        columns={columns}
        rowName={subscriberName}
        rowHref={(row) => subscriberHref(row.subscriber_id)}
        filtered={Boolean(search)}
        toolbar={
          <TableToolbar
            search={
              <TableSearch
                label="Search by ID or email"
                value={text}
                onValueChange={type}
                loading={query.isPlaceholderData}
              />
            }
          />
        }
        onClear={() => {
          type('');
          writeAddress('', { q: '', page: '' });
        }}
        nothingFound={{
          title: `Nobody matches “${search}”`,
          text: 'The search looks at the ID and the email address.',
          clear: 'Show everyone',
        }}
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
        done={(added) => router.push(subscriberHref(added))}
      />
      <AddManyDialog open={many} close={() => setMany(false)} />
    </PageBody>
  );
}

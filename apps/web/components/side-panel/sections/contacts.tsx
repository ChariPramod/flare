'use client';
import { useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { List as ListIcon, ListFilter } from 'lucide-react';
import { useAction } from '../../../lib/api';
import { Button, ErrorBox, Field, Modal } from '../../ui';
import { useQuiet } from './data';
import { whole } from './numbers';
import { AddButton, More, QuerySection, Row, Rows } from './parts';
import type { SectionProps } from './types';

const SegmentBuilder = dynamic(() =>
  import('../../segment-builder').then((module) => module.SegmentBuilder),
);
type List = { id: string; name: string; contact_count: number };
type Segment = { id: string; name: string };
const table = '/audience/contacts';
const limit = 5;

export function ContactsSection({ writable }: SectionProps) {
  const lists = useQuiet<List[]>('contact-lists');
  const segments = useQuiet<Segment[]>('audience-segments');
  const params = useSearchParams();
  const filtering = [table, '/audience'].includes(usePathname());
  const [adding, setAdding] = useState<'list' | 'segment'>();
  const row = (key: 'list_id' | 'segment_id', item: Segment, count: ReactNode) => {
    const selected = filtering && params.get(key) === item.id;
    return (
      <Row
        key={item.id}
        href={selected ? table : `${table}?${key}=${item.id}`}
        selected={selected}
        leading={key === 'list_id' ? <ListIcon /> : <ListFilter />}
        title={item.name}
        trailing={count}
      />
    );
  };
  return (
    <>
      <QuerySection
        query={lists}
        label="Lists"
        empty="No lists yet"
        isEmpty={(rows) => !rows.length}
        action={writable && <AddButton label="Create a list" onClick={() => setAdding('list')} />}
      >
        {(rows) => (
          <>
            <Rows>
              {rows
                .slice(0, limit)
                .map((list) => row('list_id', list, whole(list.contact_count ?? 0)))}
            </Rows>
            <More href="/audience/lists" shown={limit} total={rows.length} />
          </>
        )}
      </QuerySection>
      <QuerySection
        query={segments}
        label="Segments"
        empty="No segments yet"
        isEmpty={(rows) => !rows.length}
        action={
          writable && <AddButton label="Create a segment" onClick={() => setAdding('segment')} />
        }
      >
        {(rows) => (
          <>
            <Rows>
              {rows
                .slice(0, limit)
                .map((segment) => row('segment_id', segment, <SegmentCount id={segment.id} />))}
            </Rows>
            <More href="/audience/segments" shown={limit} total={rows.length} />
          </>
        )}
      </QuerySection>
      {adding === 'list' && <NewList close={() => setAdding(undefined)} />}
      {adding === 'segment' && (
        <SegmentBuilder
          segment={null}
          close={() => setAdding(undefined)}
          saved={() => {
            setAdding(undefined);
            void segments.refetch();
          }}
        />
      )}
    </>
  );
}

function SegmentCount({ id }: { id: string }) {
  const { data } = useQuiet<{ total: number }>(`contacts?limit=1&page=1&segment_id=${id}`);
  return data ? whole(data.total) : null;
}

function NewList({ close }: { close: () => void }) {
  const router = useRouter();
  const create = useAction<{ id: string }>('contact-lists', 'POST', false, {
    successMessage: 'List created',
  });
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      pending={create.isPending}
      title="Create a list"
      description="Then add people to it from the Contacts tab, or import a file into it."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(Object.fromEntries(new FormData(event.currentTarget)), {
            onSuccess: (list) => {
              close();
              router.push(`${table}?list_id=${list.id}`);
            },
          });
        }}
      >
        <Field label="List name">
          <input name="name" required maxLength={120} />
        </Field>
        <ErrorBox error={create.error} />
        <div className="dialog-actions">
          <Button className="primary" disabled={create.isPending}>
            Save list
          </Button>
        </div>
      </form>
    </Modal>
  );
}

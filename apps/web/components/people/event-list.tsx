'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, pretty, useApi } from '../../lib/api';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { TableTitle, type TableColumn } from '../ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { Select, SelectItem } from '../ds/select';
import { TableToolbar } from '../ds/table-toolbar';
import { actorHref, actorText, type Actor } from '../monitoring/actor';
import { useEventTypes } from '../operations/event-picker';
import { groupOf, wholeGroup } from '../operations/webhook-data';
import { CursorList, cursorSize, writeAddress, type CursorPage } from '../sending-list';
import { When } from '../sending-parts';
import { sentence } from '../side-panel/sections/activity';
import { aboutEvent, eventHref } from './event-text';
import styles from './people.module.css';

type FlareEvent = {
  id: string;
  type: string;
  created_at: string;
  actor: Actor | null;
  data: Record<string, unknown>;
};
const every = 'every';

export function EventList() {
  const params = useSearchParams();
  const kind = params.get('kind') ?? '';
  const after = params.get('after') ?? '';
  const [chosen, setChosen] = useState<FlareEvent>();
  const [open, setOpen] = useState(false);
  const types = useEventTypes().data?.data ?? [];
  const kinds = [...new Set([...(kind ? [kind] : []), ...types.map(({ type }) => groupOf(type))])];
  const search = new URLSearchParams({
    limit: String(cursorSize),
    ...(kind && { types: wholeGroup(kind) }),
    ...(after && { after }),
  });
  const query = useApi<CursorPage<FlareEvent>>(`platform/activity?${search}`, 5000, true);
  const columns: TableColumn<FlareEvent>[] = [
    {
      id: 'event',
      header: 'Event',
      cell: ({ type, data }) => {
        const about = aboutEvent(data);
        return (
          <TableTitle title={sentence(type)} detail={about && <span title={about}>{about}</span>} />
        );
      },
    },
    {
      id: 'actor',
      header: 'Done by',
      width: 240,
      cell: ({ actor }) => {
        const text = actorText(actor) ?? 'Not recorded';
        return <span title={text}>{text}</span>;
      },
    },
    { id: 'when', header: 'When', width: 140, cell: (row) => <When at={row.created_at} /> },
  ];
  return (
    <>
      <CursorList
        label="Events"
        noun="events"
        query={query}
        place={String(search)}
        after={after}
        onTurn={(next) => writeAddress('', { after: next }, 'push')}
        columns={columns}
        rowName={({ type }) => sentence(type)}
        onRowOpen={(event) => {
          setChosen(event);
          setOpen(true);
        }}
        filtered={Boolean(kind || after)}
        toolbar={
          <TableToolbar>
            <Select
              aria-label="Kind of event"
              size="sm"
              className={styles.pick}
              value={kind || every}
              onValueChange={(value) =>
                writeAddress('', { kind: value === every ? '' : value, after: '' })
              }
            >
              <SelectItem value={every}>Every kind</SelectItem>
              {kinds.map((value) => (
                <SelectItem key={value} value={value}>
                  {sentence(value)}
                </SelectItem>
              ))}
            </Select>
          </TableToolbar>
        }
        nothingFound={
          <EmptyState
            kind="no-results"
            picture={<EmptyPicture name="search" />}
            title="No event of this kind"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => writeAddress('', { kind: '', after: '' })}
              >
                Show every event
              </Button>
            }
          >
            Nothing of this kind happened in this environment yet.
          </EmptyState>
        }
        empty={
          <EmptyState picture={<EmptyPicture name="events" />} title="Nothing happened yet">
            Each email, contact, domain and automation that changes gets a row here.
          </EmptyState>
        }
      />
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent>{chosen && <EventFace event={chosen} />}</DrawerContent>
      </Drawer>
    </>
  );
}

function EventFace({ event }: { event: FlareEvent }) {
  const description = useEventTypes().data?.data.find(({ type }) => type === event.type);
  const href = eventHref(event.type, event.data);
  const by = actorText(event.actor) ?? 'Not recorded';
  const actor = actorHref(event.actor);
  return (
    <>
      <DrawerHeader title={sentence(event.type)} description={description?.description} />
      <DrawerBody>
        <div className={styles.stack}>
          <KeyValueList>
            <KeyValue label="Done by">{actor ? <Link href={actor}>{by}</Link> : by}</KeyValue>
            <KeyValue label="When">{date(event.created_at)}</KeyValue>
            <KeyValue label="Event ID" mono copy={event.id}>
              {event.id}
            </KeyValue>
          </KeyValueList>
          <CodeBlock language="json" code={pretty(event.data)} />
        </div>
      </DrawerBody>
      {href && (
        <DrawerFooter>
          <Button href={href}>{`Open the ${sentence(groupOf(event.type)).toLowerCase()}`}</Button>
        </DrawerFooter>
      )}
    </>
  );
}

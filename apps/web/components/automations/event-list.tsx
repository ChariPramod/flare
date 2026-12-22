'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { Failure, NothingFound } from '../content-parts';
import { StatusPill } from '../ds/badge';
import { DataTable, TableTitle, type TableColumn } from '../ds/data-table';
import { Drawer, DrawerContent } from '../ds/drawer';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { useTyped, writeAddress, type CursorPage } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { EventDetail } from './event-detail';
import styles from './events.module.css';
import { contactCreated, knownEvents, type EventDefinition, type KnownEvent } from './events';
import type { Automation } from './use-automation-draft';

const namesOf = (rows: { name: string }[]) => rows.map(({ name }) => name).join(', ');
const fieldsOf = ({ name, definition }: KnownEvent) => {
  if (name === contactCreated) return 'Arrives by itself when a contact is added';
  const fields = Object.keys(definition?.schema ?? {});
  return fields.length ? `With ${fields.join(', ')}` : 'Accepts any data';
};

function Automations({ rows }: { rows: KnownEvent['starts'] }) {
  if (!rows.length) return '–';
  return <span title={namesOf(rows)}>{namesOf(rows)}</span>;
}

const columns: TableColumn<KnownEvent>[] = [
  {
    id: 'name',
    header: 'Event',
    cell: (event) => (
      <TableTitle
        title={<span className={styles.name}>{event.name}</span>}
        detail={fieldsOf(event)}
      />
    ),
  },
  {
    id: 'starts',
    header: 'Starts',
    width: 240,
    cell: ({ starts }) => <Automations rows={starts} />,
  },
  {
    id: 'continues',
    header: 'Waited for by',
    width: 200,
    cell: ({ continues }) => <Automations rows={continues} />,
  },
  {
    id: 'state',
    header: 'Status',
    kind: 'pill',
    width: 136,
    cell: ({ starts, continues }) =>
      [...starts, ...continues].some(({ enabled }) => enabled) ? (
        <StatusPill tone="sage">Listening</StatusPill>
      ) : (
        <StatusPill tone="neutral">Not used</StatusPill>
      ),
  },
];

export function EventList({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const automations = useApi<Automation[]>('automations');
  const definitions = useApi<CursorPage<EventDefinition>>('platform/events?limit=100');
  const search = params.get('q') ?? '';
  const [typed, type] = useTyped(search, (q) => writeAddress('', { q }));
  const wanted = params.get('event') ?? '';
  const [shown, setShown] = useState(wanted);
  if (wanted && wanted !== shown) setShown(wanted);
  const problem = automations.error ?? definitions.error;
  const retry = () => {
    void automations.refetch();
    void definitions.refetch();
  };
  const loaded = automations.data && definitions.data;
  const events = loaded ? knownEvents(definitions.data.data, automations.data) : [];
  const words = search.trim().toLowerCase();
  const rows = events.filter(({ name }) => name.toLowerCase().includes(words));
  const event = events.find(({ name }) => name === shown) ?? {
    name: shown,
    starts: [],
    continues: [],
  };
  const close = () => writeAddress('', { event: '' });
  return (
    <>
      {problem && loaded ? (
        <ProblemBanner
          title="The events could not be refreshed"
          error={problem}
          busy={definitions.isFetching}
          onRetry={retry}
        />
      ) : null}
      <DataTable
        label="Events"
        noun="events"
        lines={2}
        loading={!loaded && !problem}
        columns={columns}
        rows={rows}
        rowId={({ name }) => name}
        rowName={({ name }) => name}
        onRowOpen={({ name }) => writeAddress('', { event: name }, 'push')}
        toolbar={
          <TableToolbar
            search={<TableSearch label="Search events" value={typed} onValueChange={type} />}
          />
        }
        empty={
          problem ? (
            <Failure error={problem} what="Your events" onRetry={retry} />
          ) : (
            <NothingFound text={search} onClear={() => type('')} />
          )
        }
      />
      <Drawer open={Boolean(wanted)} onOpenChange={(open) => !open && close()}>
        <DrawerContent aria-describedby={undefined}>
          {loaded && shown && (
            <EventDetail
              key={shown}
              event={event}
              automations={automations.data}
              writable={writable}
              onClose={close}
            />
          )}
        </DrawerContent>
      </Drawer>
    </>
  );
}

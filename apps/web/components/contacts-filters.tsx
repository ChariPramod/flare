'use client';

import { Bell, CircleDot, ListChecks, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/api';
import { statusLabels } from '../lib/contacts';
import styles from './contacts.module.css';
import { Button } from './ds/button';
import { Filters, type Filter, type FilterField } from './ds/filters';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { Segment, Segmented } from './ds/segmented';

type Named = { id: string; name: string };
const shownSegments = 4;
const everyone = 'everyone';

function SegmentPill({ id, name }: { id: string; name: string }) {
  const { data } = useApi<{ total: number }>(`contacts?limit=1&page=1&segment_id=${id}`);
  return (
    <Segment value={id} count={data?.total} className={styles.pill}>
      {name}
    </Segment>
  );
}

export function SegmentRow({
  total,
  segments,
  chosen,
  writable,
  onChoose,
  onCreate,
}: {
  total?: number;
  segments: Named[];
  chosen: string;
  writable: boolean;
  onChoose: (id: string) => void;
  onCreate: () => void;
}) {
  const first = segments.slice(0, shownSegments);
  const extra = segments.find(({ id }) => id === chosen && !first.some((item) => item.id === id));
  const pills = extra ? [...first, extra] : first;
  const hidden = segments.filter(({ id }) => !pills.some((item) => item.id === id));
  return (
    <div className={styles.segments} data-tour="audience-segments">
      {pills.length > 0 && (
        <div className={styles.pills}>
          <Segmented
            label="Segments"
            value={chosen || everyone}
            onValueChange={(id) => onChoose(id === everyone ? '' : id)}
            className={styles.track}
          >
            <Segment value={everyone} count={total} className={styles.pill}>
              Everyone
            </Segment>
            {pills.map((segment) => (
              <SegmentPill key={segment.id} {...segment} />
            ))}
          </Segmented>
        </div>
      )}
      {hidden.length > 0 && (
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="sm">
              {hidden.length} more
            </Button>
          </MenuTrigger>
          <MenuContent className={styles.longMenu}>
            {hidden.map(({ id, name }) => (
              <MenuItem key={id} onSelect={() => onChoose(id)}>
                {name}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      {writable && (
        <Button variant="ghost" size="sm" leading={<Plus aria-hidden="true" />} onClick={onCreate}>
          New segment
        </Button>
      )}
    </div>
  );
}

type Chosen = { status: string; list_id: string; topic_id: string };
const chipOf = (field: string, value: string): Filter => ({
  id: `${field}-1`,
  field,
  operator: 'is',
  values: value ? [value] : [],
});
const keys = ['status', 'list_id', 'topic_id'] as const;
const chipsFrom = (chosen: Chosen) =>
  keys.flatMap((key) => (chosen[key] ? [chipOf(key, chosen[key])] : []));
const chosenFrom = (chips: Filter[]): Chosen => {
  const valueOf = (key: string) => chips.find(({ field }) => field === key)?.values[0] ?? '';
  return { status: valueOf('status'), list_id: valueOf('list_id'), topic_id: valueOf('topic_id') };
};

export function ContactFilterChips({
  status,
  list_id,
  topic_id,
  lists,
  topics,
  onChange,
}: Chosen & { lists: Named[]; topics: Named[]; onChange: (next: Chosen) => void }) {
  const [chips, setChips] = useState(() => chipsFrom({ status, list_id, topic_id }));
  const [turn, setTurn] = useState(0);
  const current = useRef(chips);
  useEffect(() => {
    const mine = chosenFrom(current.current);
    if (mine.status === status && mine.list_id === list_id && mine.topic_id === topic_id) return;
    current.current = chipsFrom({ status, list_id, topic_id });
    setChips(current.current);
    setTurn((now) => now + 1);
  }, [status, list_id, topic_id]);
  const only = [{ value: 'is', label: 'is' }];
  const fields: FilterField[] = [
    {
      id: 'status',
      label: 'Status',
      icon: <CircleDot size={14} aria-hidden="true" />,
      operators: only,
      options: Object.entries(statusLabels).map(([value, label]) => ({ value, label })),
    },
    {
      id: 'list_id',
      label: 'List',
      icon: <ListChecks size={14} aria-hidden="true" />,
      operators: only,
      options: lists.map(({ id, name }) => ({ value: id, label: name })),
    },
    {
      id: 'topic_id',
      label: 'Topic',
      icon: <Bell size={14} aria-hidden="true" />,
      operators: only,
      options: topics.map(({ id, name }) => ({ value: id, label: name })),
    },
  ];
  return (
    <Filters
      key={turn}
      fields={fields}
      value={chips}
      onValueChange={(next) => {
        const kept = next
          .filter((chip, index) => !next.slice(index + 1).some(({ field }) => field === chip.field))
          .map((chip) => ({ ...chip, values: chip.values.slice(-1) }));
        current.current = kept;
        setChips(kept);
        onChange(chosenFrom(kept));
      }}
    />
  );
}

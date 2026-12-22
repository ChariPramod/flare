'use client';
import { Braces, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { pretty, useApi } from '../../lib/api';
import { Button, IconButton } from '../ds/button';
import { Checkbox } from '../ds/checkbox';
import { CodeBlock } from '../ds/code-block';
import { ScrollBody } from '../ds/scroll-body';
import { SearchField } from '../ds/search-field';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { Tag } from '../ds/tag';
import { ReadError } from '../monitoring/parts';
import { words } from '../sending-parts';
import styles from './event-picker.module.css';
import {
  groupIsWhole,
  groupOf,
  isChosen,
  toggleEvent,
  toggleGroup,
  unknownEvents,
  type EventType,
} from './webhook-data';

export const useEventTypes = () => useApi<{ data: EventType[] }>('platform/webhooks/event-types');

function EventRow({
  event,
  checked,
  onToggle,
}: {
  event: EventType;
  checked: boolean;
  onToggle: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className={styles.event}>
      <div className={styles.row}>
        <Checkbox
          label={<span className={styles.type}>{event.type}</span>}
          description={event.description}
          checked={checked}
          onCheckedChange={onToggle}
        />
        <IconButton
          label={`${open ? 'Hide' : 'See'} a sample of ${event.type}`}
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Braces size={16} aria-hidden="true" />
        </IconButton>
      </div>
      {open && <CodeBlock language="json" code={pretty(event.sample)} />}
    </li>
  );
}

export function EventPicker({
  events,
  onChange,
}: {
  events: string[];
  onChange: (events: string[]) => void;
}) {
  const query = useEventTypes();
  const [search, setSearch] = useState('');
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const all = query.data?.data ?? [];
  const types = all.map(({ type }) => type);
  const wanted = search.trim().toLowerCase();
  const found = all.filter(({ type, description }) =>
    `${type} ${description}`.toLowerCase().includes(wanted),
  );
  const groups = [...new Set(found.map(({ type }) => groupOf(type)))];
  const strange = types.length ? unknownEvents(events, types) : [];
  const count = types.filter((type) => isChosen(events, type)).length;
  return (
    <div className={styles.picker}>
      <div className={styles.top}>
        <SearchField
          label="Search events"
          placeholder="Search, for example bounced"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
        />
        <span role="status">{types.length > 0 && `${count} of ${types.length} events chosen`}</span>
      </div>
      <ReadError query={query} />
      {!query.error && (
        <ScrollBody frameClassName={styles.frame} className={styles.scroll}>
          <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={8} />}>
            {groups.map((group) => {
              const items = found.filter(({ type }) => groupOf(type) === group);
              const members = types.filter((type) => groupOf(type) === group);
              const chosen = members.filter((type) => isChosen(events, type)).length;
              const whole = groupIsWhole(events, group);
              const open = Boolean(wanted) || (opened[group] ?? (chosen > 0 && !whole));
              const name = words(group);
              return (
                <section key={group} aria-label={`${name} events`} className={styles.group}>
                  <div className={styles.row}>
                    <Checkbox
                      label={`Every ${group} event`}
                      description={
                        whole
                          ? `All ${members.length}, and new ones Flare adds later`
                          : `${chosen} of ${members.length} chosen`
                      }
                      checked={whole || (chosen > 0 && 'indeterminate')}
                      onCheckedChange={() => onChange(toggleGroup(events, group, types))}
                    />
                    {!wanted && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={open}
                        aria-label={`${open ? 'Hide' : 'Show'} the ${group} events`}
                        trailing={
                          <ChevronRight
                            size={16}
                            aria-hidden="true"
                            className={styles.chevron}
                            data-open={open || undefined}
                          />
                        }
                        onClick={() => setOpened({ ...opened, [group]: !open })}
                      >
                        {open ? 'Hide' : 'Show'}
                      </Button>
                    )}
                  </div>
                  {open && (
                    <ul className={styles.events}>
                      {items.map((event) => (
                        <EventRow
                          key={event.type}
                          event={event}
                          checked={isChosen(events, event.type)}
                          onToggle={() => onChange(toggleEvent(events, event.type, types))}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
            {types.length > 0 && !found.length && (
              <p className={styles.quiet}>No event matches “{search.trim()}”.</p>
            )}
          </SkeletonSwap>
        </ScrollBody>
      )}
      {strange.length > 0 && (
        <div className={styles.strange}>
          <p className={styles.quiet}>
            Names Flare does not know. They never match a built-in event.
          </p>
          <span role="list" className={styles.tags}>
            {strange.map((name) => (
              <Tag
                key={name}
                value={name}
                onRemove={() => onChange(events.filter((event) => event !== name))}
              />
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

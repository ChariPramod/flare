'use client';

import * as Radix from '@radix-ui/react-dialog';
import { CornerDownLeft, Search, SearchX } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  filterCommands,
  matchParts,
  stepRow,
  type CommandEntry,
  type CommandGroup,
} from './command-filter';
import { moved } from './input-modality';
import { Kbd } from './kbd';
import { useReturnFocus } from './overlay-focus';
import styles from './command.module.css';
import popup from './popup.module.css';

export type { CommandEntry, CommandGroup } from './command-filter';

function Title({ id, text, query }: { id: string; text: string; query: string }) {
  const parts = matchParts(text, query);
  if (!parts)
    return (
      <span id={id} className={styles.title}>
        {text}
      </span>
    );
  return (
    <span id={id} className={styles.title} data-matched="">
      {parts[0]}
      <mark>{parts[1]}</mark>
      {parts[2]}
    </span>
  );
}

export function Command({
  groups,
  onSelect,
  label = 'Search pages and actions',
  placeholder = 'Search pages and actions',
  defaultQuery = '',
  escape = <Kbd>esc</Kbd>,
}: {
  groups: CommandGroup[];
  onSelect: (entry: CommandEntry) => void;
  label?: string;
  placeholder?: string;
  defaultQuery?: string;
  escape?: ReactNode;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(defaultQuery);
  const [active, setActive] = useState(0);
  const found = filterCommands(groups, query);
  const all = found.flatMap(({ items }) => items);
  const entries = all.filter(({ blocked }) => !blocked);
  const chosen = entries[active];
  const rowId = (entry: CommandEntry) => `${id}-${entry.id}`;
  const move = (step: 1 | -1) => {
    const next = stepRow(active, entries.length, step);
    setActive(next);
    if (next === 0) list.current?.scrollTo(0, 0);
    else if (entries[next]) {
      document.getElementById(rowId(entries[next]))?.scrollIntoView({ block: 'nearest' });
    }
  };
  const press = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Enter' && chosen) onSelect(chosen);
    else return;
    event.preventDefault();
  };
  return (
    <div data-slot="command" className={styles.command}>
      <div className={styles.search}>
        <Search size={20} aria-hidden="true" />
        <input
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={chosen && rowId(chosen)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder}
          className={styles.input}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            list.current?.scrollTo(0, 0);
          }}
          onKeyDown={press}
        />
        {escape}
      </div>
      <div
        ref={list}
        className={styles.list}
        id={`${id}-list`}
        role="listbox"
        aria-label={label}
        tabIndex={-1}
        onPointerDown={(event) => event.preventDefault()}
      >
        {found.map(({ heading, items }, index) => (
          <div
            key={heading}
            role="group"
            aria-labelledby={`${id}-group-${index}`}
            className={styles.group}
          >
            <div id={`${id}-group-${index}`} className={popup.label}>
              {heading}
            </div>
            {items.map((entry) => (
              <div
                key={entry.id}
                id={rowId(entry)}
                role="option"
                aria-labelledby={`${rowId(entry)}-title`}
                aria-describedby={`${rowId(entry)}-hint ${rowId(entry)}-end`}
                aria-selected={entry === chosen}
                aria-disabled={entry.blocked ? true : undefined}
                data-disabled={entry.blocked ? '' : undefined}
                data-highlighted={entry === chosen || undefined}
                className={styles.row}
                onPointerMove={(event) => {
                  if (!entry.blocked && moved(event) && entry !== chosen)
                    setActive(entries.indexOf(entry));
                }}
                onClick={() => !entry.blocked && onSelect(entry)}
              >
                {entry.icon && (
                  <span className={popup.icon} aria-hidden="true">
                    {entry.icon}
                  </span>
                )}
                <Title id={`${rowId(entry)}-title`} text={entry.title} query={query} />
                {entry.hint && (
                  <span id={`${rowId(entry)}-hint`} className={styles.hint}>
                    {entry.hint}
                  </span>
                )}
                <span id={`${rowId(entry)}-end`} className={styles.end}>
                  {entry.note && <span className={styles.reason}>{entry.note}</span>}
                  {entry.blocked && <span className={styles.reason}>{entry.blocked}</span>}
                  {entry.shortcut && !entry.blocked && <Kbd variant="plain">{entry.shortcut}</Kbd>}
                  {entry === chosen && <CornerDownLeft size={16} aria-hidden="true" />}
                </span>
              </div>
            ))}
          </div>
        ))}
        {!all.length && (
          <div role="presentation" className={styles.empty}>
            <SearchX size={16} aria-hidden="true" />
            No results for “{query.trim()}”
          </div>
        )}
      </div>
      <span role="status" className="visually-hidden">
        {query && (all.length ? `${all.length} results` : `No results for ${query}`)}
      </span>
      <div className={styles.footer} aria-hidden="true">
        <span>
          <Kbd keys={['↑', '↓']} variant="boxed" /> Move
        </span>
        <span>
          <Kbd variant="boxed">↵</Kbd> Open
        </span>
        <span className={styles.count}>
          {all.length} {all.length === 1 ? 'result' : 'results'}
        </span>
      </div>
    </div>
  );
}

export function CommandDialog({
  open,
  onOpenChange,
  title = 'Command palette',
  ...command
}: Omit<Parameters<typeof Command>[0], 'escape'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
}) {
  const focus = useReturnFocus({});
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay data-slot="command-scrim" data-reduced="fade" className={styles.scrim} />
        <Radix.Content
          {...focus}
          aria-describedby={undefined}
          data-slot="command-dialog"
          data-reduced="fade"
          className={styles.dialog}
        >
          <Radix.Title className="visually-hidden">{title}</Radix.Title>
          <Command
            {...command}
            escape={
              <Radix.Close className={styles.escape} aria-label="Close">
                <Kbd variant="boxed">esc</Kbd>
              </Radix.Close>
            }
          />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

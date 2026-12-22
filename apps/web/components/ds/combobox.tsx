'use client';

import { Check, ChevronsUpDown, Plus } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import styles from './combobox.module.css';
import { filterOptions, fold, groupOptions, matchAt, stepOption, type Option } from './options';
import { Popover, PopoverAnchor, PopoverContent } from './popover';
import popup from './popup.module.css';
import { Spinner } from './spinner';
import { FieldBox, useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';

export type { Option } from './options';

const createValue = '__create__';
const rowId = (listId: string, index: number) => `${listId}-row-${index}`;

function Matched({ label, query }: { label: string; query: string }) {
  const range = matchAt(label, query);
  if (!range) return label;
  const letters = [...label];
  return (
    <>
      {letters.slice(0, range[0]).join('')}
      <b className={styles.match}>{letters.slice(...range).join('')}</b>
      {letters.slice(range[1]).join('')}
    </>
  );
}

export function OptionList({
  id,
  label,
  options,
  query = '',
  selected,
  active,
  loading = false,
  empty = 'No matches',
  createLabel,
  onActive,
  onPick,
}: {
  id: string;
  label: string;
  options: Option[];
  query?: string;
  selected?: string | null;
  active?: string;
  loading?: boolean;
  empty?: ReactNode;
  createLabel?: string;
  onActive?: (value: string) => void;
  onPick?: (value: string) => void;
}) {
  let position = 0;
  const row = (value: string, content: ReactNode, disabled = false) => (
    <div
      key={value}
      id={rowId(id, position++)}
      role="option"
      aria-selected={value === selected}
      aria-disabled={disabled || undefined}
      data-disabled={disabled || undefined}
      data-highlighted={value === active || undefined}
      className={popup.row}
      onPointerMove={() => !disabled && value !== active && onActive?.(value)}
      onClick={() => !disabled && onPick?.(value)}
    >
      {content}
    </div>
  );
  return (
    <div
      id={id}
      role="listbox"
      aria-label={label}
      aria-busy={loading || undefined}
      className={styles.list}
      onPointerDown={(event) => event.preventDefault()}
    >
      {!loading &&
        groupOptions(options).map(({ name, items }, index) => (
          <div
            key={name}
            role={name ? 'group' : 'presentation'}
            aria-labelledby={name ? `${id}-group-${index}` : undefined}
          >
            {name && (
              <div id={`${id}-group-${index}`} className={popup.label}>
                {name}
              </div>
            )}
            {items.map((option) =>
              row(
                option.value,
                <>
                  {option.icon && <span className={popup.icon}>{option.icon}</span>}
                  <span className={popup.text}>
                    <Matched label={option.label} query={query} />
                  </span>
                  {option.hint && <span className={styles.hint}>{option.hint}</span>}
                  <span className={popup.end}>
                    {option.value === selected && <Check size={16} aria-hidden="true" />}
                  </span>
                </>,
                option.disabled,
              ),
            )}
          </div>
        ))}
      {loading && (
        <div role="presentation" className={`${popup.row} ${styles.quiet}`}>
          <Spinner size={16} label={null} />
          <span className={popup.text}>Loading</span>
        </div>
      )}
      {!loading && !options.length && !createLabel && (
        <div role="presentation" className={`${popup.row} ${styles.quiet}`}>
          <span className={popup.text}>{empty}</span>
        </div>
      )}
      {!loading &&
        createLabel &&
        row(
          createValue,
          <>
            <span className={popup.icon}>
              <Plus size={16} aria-hidden="true" />
            </span>
            <span className={popup.text}>{createLabel}</span>
          </>,
        )}
    </div>
  );
}

export function Combobox({
  options,
  value,
  onValueChange,
  onCreate,
  onQueryChange,
  id,
  label = 'Options',
  placeholder = 'Search or choose',
  size = 'md',
  tone = 'well',
  leading,
  invalid,
  disabled,
  loading = false,
  empty,
  className = '',
}: {
  options: Option[];
  value: string | null;
  onValueChange: (value: string) => void;
  onCreate?: (text: string) => void;
  onQueryChange?: (query: string) => void;
  id?: string;
  label?: string;
  placeholder?: string;
  size?: FieldSize;
  tone?: FieldTone;
  leading?: ReactNode;
  invalid?: boolean;
  disabled?: boolean;
  loading?: boolean;
  empty?: ReactNode;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const listId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState<string>();
  const chosen = options.find((option) => option.value === value);
  const shown = useMemo(
    () => groupOptions(filterOptions(options, typed ? query : '')).flatMap(({ items }) => items),
    [options, query, typed],
  );
  const text = query.trim();
  const creates =
    Boolean(onCreate) &&
    typed &&
    text !== '' &&
    !options.some((option) => fold(option.label) === fold(text));
  const rows = loading ? [] : creates ? [...shown, { value: createValue, label: text }] : shown;
  const activeIndex = rows.findIndex((row) => row.value === active);
  const activeId = activeIndex < 0 ? undefined : rowId(listId, activeIndex);

  const show = (next: boolean) => {
    if (next === open || (next && disabled)) return;
    if (next) {
      setQuery(chosen?.label ?? '');
      setTyped(false);
      setActive(chosen?.value);
    }
    setOpen(next);
  };
  const search = (next: string) => {
    show(true);
    setQuery(next);
    setTyped(true);
    const [first] = filterOptions(options, next).filter((option) => !option.disabled);
    setActive(first?.value ?? createValue);
    onQueryChange?.(next);
  };
  const pick = (next: string) => {
    if (next === createValue) onCreate?.(text);
    else onValueChange(next);
    show(false);
  };

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeId]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp' || (open && (key === 'Home' || key === 'End'))) {
      event.preventDefault();
      if (!open) return show(true);
      if (event.altKey && key === 'ArrowUp') return show(false);
      setActive(rows[stepOption(rows, activeIndex, key)]?.value);
    } else if (key === 'Enter' && open) {
      event.preventDefault();
      if (activeIndex >= 0) pick(rows[activeIndex]!.value);
    } else if (key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      show(false);
    } else if (key === 'Tab') {
      show(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverAnchor asChild>
        <span ref={box} className={styles.anchor}>
          <FieldBox
            data-slot="combobox"
            data-state={open ? 'open' : 'closed'}
            size={size}
            tone={tone}
            invalid={control.invalid}
            disabled={disabled}
            className={className}
            onClick={(event) => show(!open || !(event.target as Element).closest('[data-toggle]'))}
          >
            {leading && <span className={field.leading}>{leading}</span>}
            <input
              id={control.id}
              role="combobox"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={control.labelId ? undefined : label}
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open ? activeId : undefined}
              aria-invalid={control.invalid || undefined}
              aria-describedby={control.describedBy}
              placeholder={placeholder}
              disabled={disabled}
              value={open ? query : (chosen?.label ?? '')}
              className={field.control}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => search(event.target.value)}
              onKeyDown={onKeyDown}
              onBlur={() => show(false)}
            />
            <span data-toggle="" aria-hidden="true" className={styles.chevron}>
              <ChevronsUpDown size={16} />
            </span>
          </FieldBox>
        </span>
      </PopoverAnchor>
      <PopoverContent
        role="presentation"
        className={styles.content}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (box.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <OptionList
          id={listId}
          label={label}
          options={shown}
          query={typed ? query : ''}
          selected={value}
          active={active}
          loading={loading}
          empty={empty}
          createLabel={creates ? `Create “${text}”` : undefined}
          onActive={setActive}
          onPick={pick}
        />
      </PopoverContent>
      <span role="status" className="visually-hidden">
        {open && typed && !loading && (rows.length ? `${rows.length} found` : 'No matches')}
      </span>
    </Popover>
  );
}

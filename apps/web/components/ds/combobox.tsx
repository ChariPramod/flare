'use client';

import { Check, ChevronsUpDown, Lock, Plus } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import styles from './combobox.module.css';
import { KeyHints } from './key-hints';
import {
  chooseAll,
  filterOptions,
  fold,
  groupOptions,
  matchAt,
  stepOption,
  toggleValue,
  type Option,
} from './options';
import { Popover, PopoverAnchor, PopoverContent } from './popover';
import popup from './popup.module.css';
import { Spinner } from './spinner';
import { Tag, TagRuler } from './tag';
import { ClearButton, FieldBox, useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';
import { useFit } from './use-fit';

export type { Option } from './options';

const createValue = '__create__';
const allValue = '__all__';
const noneValue = '__none__';
const keepFocus = (event: PointerEvent | MouseEvent) => event.preventDefault();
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

type ListActions = { all: string; allDisabled: boolean; noneDisabled: boolean };

export function OptionList({
  id,
  label,
  options,
  query = '',
  selected,
  active,
  loading = false,
  empty = 'No matches',
  emptyHelp,
  createLabel,
  actions,
  bare = false,
  onActive,
  onPick,
}: {
  id: string;
  label: string;
  options: Option[];
  query?: string;
  selected?: string | string[] | null;
  active?: string;
  loading?: boolean;
  empty?: ReactNode;
  emptyHelp?: ReactNode;
  createLabel?: string;
  actions?: ListActions;
  bare?: boolean;
  onActive?: (value: string) => void;
  onPick?: (value: string) => void;
}) {
  const many = Array.isArray(selected);
  const chosen = (value: string) => (many ? selected.includes(value) : value === selected);
  const nothing = !loading && !options.length;
  let position = 0;
  const row = (value: string, content: ReactNode, disabled = false, className = '') => (
    <div
      key={value}
      id={rowId(id, position++)}
      role="option"
      aria-selected={chosen(value)}
      aria-disabled={disabled || undefined}
      data-disabled={disabled || undefined}
      data-highlighted={value === active || undefined}
      className={`${popup.row} ${className}`}
      onPointerMove={() => !disabled && value !== active && onActive?.(value)}
      onClick={() => !disabled && onPick?.(value)}
    >
      {content}
    </div>
  );
  return (
    <div
      id={id}
      role={bare ? 'presentation' : 'listbox'}
      aria-label={bare ? undefined : label}
      aria-busy={loading || undefined}
      aria-multiselectable={many || undefined}
      className={styles.listbox}
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
    >
      {!loading && actions && (
        <div role="group" aria-label="All of them" className={styles.actions}>
          {row(allValue, actions.all, actions.allDisabled, styles.action)}
          {row(noneValue, 'Clear', actions.noneDisabled, styles.action)}
        </div>
      )}
      <div role="presentation" className={styles.list}>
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
                    {many && (
                      <span
                        className={styles.mark}
                        data-checked={chosen(option.value) || undefined}
                      >
                        <Check size={12} aria-hidden="true" />
                      </span>
                    )}
                    {option.icon && <span className={popup.icon}>{option.icon}</span>}
                    <span className={popup.text}>
                      <Matched label={option.label} query={query} />
                    </span>
                    {option.hint && <span className={styles.hint}>{option.hint}</span>}
                    {(!many || option.disabled) && (
                      <span className={popup.end}>
                        {option.disabled ? (
                          <Lock size={14} aria-hidden="true" />
                        ) : (
                          chosen(option.value) && <Check size={16} aria-hidden="true" />
                        )}
                      </span>
                    )}
                  </>,
                  option.disabled,
                  styles.option,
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
        {nothing && emptyHelp && (
          <div role="presentation" className={styles.empty}>
            <span className={styles.emptyTitle}>{empty}</span>
            <span className={styles.emptyHelp}>{emptyHelp}</span>
          </div>
        )}
        {nothing && !emptyHelp && !createLabel && (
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
    </div>
  );
}

type SharedProps = {
  options: Option[];
  onCreate?: (text: string) => void;
  createWord?: string;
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
};

function Shell({
  options,
  onCreate,
  createWord = 'Create',
  onQueryChange,
  id,
  label = 'Options',
  placeholder,
  size = 'md',
  tone = 'well',
  leading,
  invalid,
  disabled,
  loading = false,
  empty,
  noun,
  className = '',
  selected,
  shownText = '',
  chosenText,
  children,
  onPick,
  onAll,
  onNone,
  onBackspace,
  onSettled,
}: SharedProps & {
  noun?: string;
  selected: string | string[] | null;
  shownText?: string;
  chosenText?: string;
  children?: ReactNode;
  onPick: (value: string) => void;
  onAll?: (options: Option[]) => void;
  onNone?: () => void;
  onBackspace?: () => void;
  onSettled?: () => void;
}) {
  const control = useField({ id, invalid });
  const listId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState<string>();
  const many = Array.isArray(selected);
  const first = many ? selected[0] : selected;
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
  const choosable = shown.filter((option) => !option.disabled);
  const actions =
    many && shown.length > 0
      ? {
          all: typed && text ? `Select ${choosable.length} found` : 'Select all',
          allDisabled: choosable.every(({ value }) => selected.includes(value)),
          noneDisabled: !selected.length,
        }
      : undefined;
  const rows: { value: string; disabled?: boolean }[] = loading
    ? []
    : [
        ...(actions
          ? [
              { value: allValue, disabled: actions.allDisabled },
              { value: noneValue, disabled: actions.noneDisabled },
            ]
          : []),
        ...shown,
        ...(creates ? [{ value: createValue }] : []),
      ];
  const activeIndex = rows.findIndex((row) => row.value === active);
  const activeId = activeIndex < 0 ? undefined : rowId(listId, activeIndex);

  const show = (next: boolean) => {
    if (next === open || (next && disabled)) return;
    if (next || many) {
      setQuery(shownText);
      setTyped(false);
      setActive(first ?? (many ? options.find((option) => !option.disabled)?.value : undefined));
    }
    setOpen(next);
  };
  const search = (next: string) => {
    show(true);
    setQuery(next);
    setTyped(true);
    const [found] = filterOptions(options, next).filter((option) => !option.disabled);
    setActive(found?.value ?? createValue);
    onQueryChange?.(next);
  };
  const pick = (next: string) => {
    if (next === allValue) onAll?.(choosable);
    else if (next === noneValue) onNone?.();
    else if (next === createValue) onCreate?.(text);
    else onPick(next);
    if (many && next !== createValue) {
      input.current?.select();
      setActive(next);
    } else show(false);
  };

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeId]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const { key } = event;
    if (event.nativeEvent.isComposing) return;
    if (key === 'Backspace' && onBackspace && !event.currentTarget.value) {
      event.preventDefault();
      if (!event.repeat) onBackspace();
      return;
    }
    if (key !== 'Shift') onSettled?.();
    if (key === 'ArrowDown' || key === 'ArrowUp' || (open && (key === 'Home' || key === 'End'))) {
      event.preventDefault();
      if (!open) return show(true);
      if (event.altKey && key === 'ArrowUp') return show(false);
      setActive(rows[stepOption(rows, activeIndex, key)]?.value);
    } else if (key === 'Enter' && open) {
      event.preventDefault();
      if (activeIndex >= 0 && !rows[activeIndex]!.disabled) pick(rows[activeIndex]!.value);
    } else if (key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      show(false);
    } else if (key === 'Tab') {
      show(false);
    }
  };
  const searching = open && typed && query !== '';

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverAnchor asChild>
        <span ref={box} className={styles.anchor}>
          <FieldBox
            data-slot={many ? 'multi-combobox' : 'combobox'}
            data-state={open ? 'open' : 'closed'}
            data-searching={searching || undefined}
            size={size}
            tone={tone}
            invalid={control.invalid}
            disabled={disabled}
            className={className}
            onClick={(event) => {
              const target = event.target as Element;
              if (target.closest('[data-slot="tag-remove"]')) return;
              show(!open || !target.closest('[data-toggle]'));
            }}
          >
            {leading && <span className={field.leading}>{leading}</span>}
            {children}
            <input
              ref={input}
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
              aria-describedby={
                [control.describedBy, chosenText !== undefined && `${listId}-chosen`]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              placeholder={placeholder}
              disabled={disabled}
              value={open ? query : shownText}
              className={field.control}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => search(event.target.value)}
              onKeyDown={onKeyDown}
              onBlur={() => {
                show(false);
                onSettled?.();
              }}
            />
            {searching ? (
              <span className={styles.clear} onPointerDown={keepFocus} onMouseDown={keepFocus}>
                <ClearButton
                  onClear={() => {
                    search('');
                    input.current?.focus();
                  }}
                />
              </span>
            ) : (
              <span data-toggle="" aria-hidden="true" className={styles.chevron}>
                <ChevronsUpDown size={16} />
              </span>
            )}
          </FieldBox>
        </span>
      </PopoverAnchor>
      <PopoverContent
        role="presentation"
        className={styles.content}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onInteractOutside={(event) => {
          if (box.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <OptionList
          id={listId}
          label={label}
          options={shown}
          query={typed ? query : ''}
          selected={selected}
          active={active}
          loading={loading}
          empty={empty ?? (noun && text ? `No ${noun} called “${text}”` : undefined)}
          emptyHelp={
            noun && !empty
              ? creates
                ? 'Check the spelling, or make a new one.'
                : 'Check the spelling.'
              : undefined
          }
          createLabel={creates ? `${createWord} “${text}”` : undefined}
          actions={actions}
          onActive={setActive}
          onPick={pick}
        />
        <KeyHints />
      </PopoverContent>
      {chosenText !== undefined && (
        <span id={`${listId}-chosen`} className="visually-hidden">
          {chosenText}
        </span>
      )}
      <span role="status" className="visually-hidden">
        {open && typed && !loading && (shown.length ? `${shown.length} found` : 'No matches')}
      </span>
    </Popover>
  );
}

export function Combobox({
  value,
  onValueChange,
  placeholder = 'Search or choose',
  noun,
  ...shared
}: SharedProps & {
  value: string | null;
  onValueChange: (value: string) => void;
  noun?: string;
}) {
  const chosen = shared.options.find((option) => option.value === value);
  return (
    <Shell
      {...shared}
      placeholder={placeholder}
      noun={noun}
      selected={value}
      shownText={chosen?.label}
      onPick={onValueChange}
    />
  );
}

export function MultiCombobox({
  values,
  onValuesChange,
  placeholder = 'Search or choose',
  noun = ['item', 'items'],
  ...shared
}: SharedProps & {
  values: string[];
  onValuesChange: (values: string[]) => void;
  noun?: [one: string, many: string];
}) {
  const line = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const [picked, setPicked] = useState(false);
  const chosen = values.map(
    (value) => shared.options.find((option) => option.value === value) ?? { value, label: value },
  );
  const fits = useFit(line, ruler, { total: values.length, keep: 0, more: 0 });
  const counted = fits < values.length;
  const count = `${values.length} ${values.length === 1 ? noun[0] : noun[1]}`;
  const change = (next: string[]) => {
    setPicked(false);
    onValuesChange(next);
  };
  return (
    <Shell
      {...shared}
      noun={noun[0]}
      selected={values}
      placeholder={values.length ? undefined : placeholder}
      chosenText={
        values.length ? `${count} chosen: ${chosen.map(({ label }) => label).join(', ')}` : ''
      }
      onPick={(value) => change(toggleValue(values, value))}
      onAll={(options) => change(chooseAll(values, options))}
      onNone={() => change([])}
      onSettled={() => setPicked(false)}
      onBackspace={() => {
        if (!values.length || counted) return;
        if (picked) change(values.slice(0, -1));
        else setPicked(true);
      }}
    >
      {values.length > 0 && (
        <span ref={line} data-slot="chosen" className={styles.chosen}>
          {counted ? (
            <span data-slot="chosen-count" aria-hidden="true" className={styles.count}>
              {count}
            </span>
          ) : (
            <span role="list" aria-label="Chosen" className={styles.tags}>
              {chosen.map(({ value, label }, index) => (
                <Tag
                  key={value}
                  value={value}
                  label={label}
                  picked={picked && index === values.length - 1}
                  disabled={shared.disabled}
                  onRemove={() => change(values.filter((item) => item !== value))}
                />
              ))}
            </span>
          )}
          <TagRuler ref={ruler} labels={chosen.map(({ label }) => label)} />
        </span>
      )}
    </Shell>
  );
}

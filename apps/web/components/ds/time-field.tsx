'use client';

import { Clock } from 'lucide-react';
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import { IconButton } from './button';
import { OptionList } from './combobox';
import { timesOfDay } from './dates';
import { KeyHints } from './key-hints';
import { stepOption, type Option } from './options';
import { Popover, PopoverAnchor, PopoverContent } from './popover';
import { FieldBox, useField, type FieldSize, type FieldTone } from './text-field';
import styles from './time-field.module.css';
import {
  formatTime,
  fromDraft,
  localHourCycle,
  parseTime,
  setPm,
  showPart,
  stepPart,
  toDraft,
  typeDigit,
  type HourCycle,
  type TimeDraft,
  type TimePart,
} from './times';

const noChange = () => () => undefined;
export function useHourCycle(wanted?: HourCycle) {
  const local = useSyncExternalStore<HourCycle>(
    noChange,
    () => localHourCycle(),
    () => 24,
  );
  return wanted ?? local;
}

const names = { hour: 'Hours', minute: 'Minutes' };

export type TimeFieldProps = {
  value: string | null;
  onValueChange: (time: string | null) => void;
  hourCycle?: HourCycle;
  step?: number;
  id?: string;
  label?: string;
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
};

export function TimeField({
  value,
  onValueChange,
  hourCycle,
  step = 30,
  id,
  label = 'Time',
  size = 'md',
  tone = 'well',
  invalid,
  disabled = false,
  className = '',
}: TimeFieldProps) {
  const control = useField({ id, invalid });
  const listId = useId();
  const hintId = useId();
  const cycle = useHourCycle(hourCycle);
  const root = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef('');
  const [draft, setDraft] = useState(() => toDraft(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string>();
  const given = toDraft(value, draft.pm);
  if (fromDraft(given) !== fromDraft(draft)) setDraft(given);

  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement && root.current?.contains(focused)) focused.select();
  });

  const change = (next: TimeDraft) => {
    setDraft(next);
    if (fromDraft(next) !== fromDraft(draft)) onValueChange(fromDraft(next));
  };
  const parts = () => [
    ...root.current!.querySelectorAll<HTMLElement>('[role="spinbutton"]:not([aria-disabled])'),
  ];
  const go = (from: HTMLElement, by: 1 | -1) => {
    const all = parts();
    all[all.indexOf(from) + by]?.focus();
  };
  const show = (next: boolean) => {
    if (disabled) return;
    typed.current = '';
    if (next) {
      const times = timesOfDay(step);
      setActive(value ? (times.findLast((time) => time <= value) ?? times[0]) : '09:00');
    }
    setOpen(next);
  };
  const type = (part: TimePart, text: string, element: HTMLElement) => {
    let next = draft;
    let done = false;
    for (const digit of text.replace(/\D/g, '')) {
      const result = typeDigit(next, part, typed.current, digit, cycle);
      next = result.draft;
      typed.current = result.typed;
      done = result.done;
    }
    change(next);
    if (done) go(element, 1);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, part: TimePart | 'half') => {
    const { key, currentTarget } = event;
    if (event.metaKey || event.ctrlKey) return;
    if (key === 'ArrowDown' && event.altKey) show(true);
    else if (key === 'ArrowUp' || key === 'ArrowDown') {
      typed.current = '';
      change(
        part === 'half'
          ? setPm(draft, !draft.pm)
          : stepPart(draft, part, key === 'ArrowUp' ? 1 : -1),
      );
    } else if (key === 'ArrowLeft') go(currentTarget, -1);
    else if (key === 'ArrowRight' || key === ':') go(currentTarget, 1);
    else if (part === 'half' && /^[ap]$/i.test(key))
      change(setPm(draft, key.toLowerCase() === 'p'));
    else if (part === 'half' && key === ' ') change(setPm(draft, !draft.pm));
    else if (key === 'Backspace' || key === 'Delete') {
      typed.current = '';
      if (part === 'half' || draft[part] === null) go(currentTarget, -1);
      else change({ ...draft, [part]: null });
    } else return;
    event.preventDefault();
  };
  const segment = (part: TimePart) => {
    const text = showPart(draft, part, cycle);
    const twelve = part === 'hour' && cycle === 12;
    return (
      <input
        id={part === 'hour' ? control.id : undefined}
        role="spinbutton"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        data-slot={`time-${part}`}
        aria-label={names[part]}
        aria-valuemin={twelve ? 1 : 0}
        aria-valuemax={twelve ? 12 : part === 'hour' ? 23 : 59}
        aria-valuenow={text ? Number(text) : undefined}
        aria-valuetext={text || 'Empty'}
        aria-invalid={control.invalid || undefined}
        aria-describedby={[control.describedBy, hintId].filter(Boolean).join(' ')}
        placeholder="--"
        disabled={disabled}
        value={text}
        className={styles.part}
        onFocus={(event) => {
          typed.current = '';
          event.currentTarget.select();
        }}
        onKeyDown={(event) => onKeyDown(event, part)}
        onChange={(event) => {
          const { data, inputType } = event.nativeEvent as InputEvent;
          if (inputType?.startsWith('delete')) change({ ...draft, [part]: null });
          else type(part, data ?? event.target.value, event.currentTarget);
        }}
        onPaste={(event) => {
          event.preventDefault();
          const time = parseTime(event.clipboardData.getData('text'));
          if (time) change(toDraft(time));
        }}
      />
    );
  };

  const times: Option[] = timesOfDay(step).map((time) => ({
    value: time,
    label: formatTime(time, cycle),
  }));
  const activeIndex = times.findIndex((time) => time.value === active);
  const choose = (time: string) => {
    change(toDraft(time));
    show(false);
  };
  useLayoutEffect(() => {
    if (!open || !active) return;
    list.current?.querySelector('[data-highlighted]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverAnchor asChild>
        <FieldBox
          data-slot="time-field"
          data-state={open ? 'open' : 'closed'}
          size={size}
          tone={tone}
          invalid={control.invalid}
          disabled={disabled}
          className={`${styles.box} ${className}`}
        >
          <IconButton
            label="Choose a time from a list"
            size="xs"
            tabIndex={-1}
            disabled={disabled}
            aria-haspopup="listbox"
            aria-expanded={open}
            className={styles.clock}
            onClick={() => show(!open)}
          >
            <Clock size={16} aria-hidden="true" />
          </IconButton>
          <span ref={root} role="group" aria-label={label} className={styles.parts}>
            {segment('hour')}
            <span aria-hidden="true" className={styles.colon}>
              :
            </span>
            {segment('minute')}
            {cycle === 12 && (
              <span
                role="spinbutton"
                tabIndex={disabled ? undefined : 0}
                data-slot="time-half"
                aria-label="AM or PM"
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={draft.pm ? 1 : 0}
                aria-valuetext={draft.pm ? 'PM' : 'AM'}
                aria-disabled={disabled || undefined}
                data-empty={draft.hour === null || undefined}
                className={`${styles.part} ${styles.half}`}
                onKeyDown={(event) => onKeyDown(event, 'half')}
                onClick={() => !disabled && change(setPm(draft, !draft.pm))}
              >
                {draft.pm ? 'PM' : 'AM'}
              </span>
            )}
          </span>
          <span id={hintId} className="visually-hidden">
            Type it, or press Alt and Down for a list.
          </span>
        </FieldBox>
      </PopoverAnchor>
      <PopoverContent
        role="presentation"
        className={styles.content}
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          list.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!root.current?.contains(document.activeElement)) parts()[0]?.focus();
        }}
        onInteractOutside={(event) => {
          if ((event.target as Element).closest(`.${CSS.escape(styles.clock!)}`)) {
            event.preventDefault();
          }
        }}
      >
        <div
          ref={list}
          role="listbox"
          tabIndex={0}
          aria-label={label}
          aria-activedescendant={activeIndex < 0 ? undefined : `${listId}-row-${activeIndex}`}
          className={styles.list}
          onKeyDown={(event) => {
            const { key } = event;
            if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
              setActive(times[stepOption(times, activeIndex, key)]?.value);
            } else if ((key === 'Enter' || key === ' ') && active) choose(active);
            else if (key === 'Tab') return show(false);
            else return;
            event.preventDefault();
          }}
        >
          <OptionList
            id={listId}
            label={label}
            options={times}
            selected={value}
            active={active}
            bare
            onActive={setActive}
            onPick={choose}
          />
        </div>
        <KeyHints />
      </PopoverContent>
    </Popover>
  );
}

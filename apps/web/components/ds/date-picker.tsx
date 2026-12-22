'use client';

import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IconButton } from './button';
import styles from './date-picker.module.css';
import {
  addMonths,
  dayForKey,
  formatDay,
  formatFullDay,
  formatMonth,
  localToday,
  monthOf,
  monthWeeks,
  timesOfDay,
} from './dates';
import { focusSource } from './input-source';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Select, SelectItem, type SelectProps } from './select';
import { useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';

const weekdays = [
  ['Mon', 'Monday'],
  ['Tue', 'Tuesday'],
  ['Wed', 'Wednesday'],
  ['Thu', 'Thursday'],
  ['Fri', 'Friday'],
  ['Sat', 'Saturday'],
  ['Sun', 'Sunday'],
] as const;

export function Calendar({
  value,
  onValueChange,
  min,
  today = localToday(),
}: {
  value: string | null;
  onValueChange: (day: string) => void;
  min?: string;
  today?: string;
}) {
  const [cursor, setCursor] = useState(value ?? (min && min > today ? min : today));
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const month = monthOf(cursor);
  const allowed = (day: string) => !min || day >= min;

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [cursor]);

  const onKeyDown = (event: KeyboardEvent) => {
    const next = dayForKey(cursor, event.key);
    if (!next) return;
    event.preventDefault();
    const target = allowed(next) ? next : min!;
    moved.current = target !== cursor;
    setCursor(target);
  };
  const turn = (months: number) => {
    const next = addMonths(cursor, months);
    setCursor(allowed(next) ? next : min!);
  };

  return (
    <div data-slot="calendar" className={styles.calendar}>
      <div className={styles.header}>
        <span aria-live="polite" className={styles.month}>
          {formatMonth(month)}
        </span>
        <IconButton
          label="Previous month"
          size="xs"
          disabled={Boolean(min) && month <= monthOf(min!)}
          onClick={() => turn(-1)}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </IconButton>
        <IconButton label="Next month" size="xs" onClick={() => turn(1)}>
          <ChevronRight size={16} aria-hidden="true" />
        </IconButton>
      </div>
      <div
        ref={grid}
        role="grid"
        aria-label={formatMonth(month)}
        className={styles.grid}
        onKeyDown={onKeyDown}
      >
        <div role="row" className={styles.row}>
          {weekdays.map(([short, full]) => (
            <span key={full} role="columnheader" aria-label={full} className={styles.weekday}>
              {short}
            </span>
          ))}
        </div>
        {monthWeeks(month).map((week) => (
          <div key={week[0]} role="row" className={styles.row}>
            {week.map((day) => (
              <span key={day} role="gridcell" aria-selected={day === value}>
                {monthOf(day) === month ? (
                  <button
                    type="button"
                    tabIndex={day === cursor ? 0 : -1}
                    aria-label={formatFullDay(day)}
                    aria-current={day === today ? 'date' : undefined}
                    data-selected={day === value || undefined}
                    disabled={!allowed(day)}
                    className={styles.day}
                    onClick={() => {
                      setCursor(day);
                      onValueChange(day);
                    }}
                  >
                    {Number(day.slice(8))}
                  </button>
                ) : (
                  <span aria-hidden="true" className={styles.outside}>
                    {Number(day.slice(8))}
                  </span>
                )}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DatePicker({
  value,
  onValueChange,
  min,
  today,
  id,
  label = 'Date',
  placeholder = 'Pick a date',
  size = 'md',
  tone = 'well',
  invalid,
  disabled,
  className = '',
}: {
  value: string | null;
  onValueChange: (day: string) => void;
  min?: string;
  today?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...focusSource}
        id={control.id}
        data-slot="date-picker"
        data-size={size}
        data-tone={tone}
        data-empty={!value || undefined}
        data-invalid={control.invalid || undefined}
        data-disabled={disabled || undefined}
        disabled={disabled}
        aria-label={
          control.labelId ? undefined : `${label}, ${value ? formatDay(value) : placeholder}`
        }
        aria-labelledby={control.labelId && `${control.labelId} ${control.id}-value`}
        aria-describedby={control.describedBy}
        className={`${field.box} ${styles.trigger} ${className}`}
      >
        <CalendarIcon size={16} aria-hidden="true" />
        <span id={`${control.id}-value`} className={styles.value}>
          {value ? formatDay(value) : placeholder}
        </span>
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        className={styles.content}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement)
            .querySelector<HTMLElement>('[role="grid"] [tabindex="0"]')
            ?.focus();
        }}
      >
        <Calendar
          value={value}
          min={min}
          today={today}
          onValueChange={(day) => {
            onValueChange(day);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export function TimeSelect({
  step = 30,
  placeholder = 'Time',
  ...rest
}: Omit<SelectProps, 'children' | 'leading'> & { step?: number }) {
  return (
    <Select
      aria-label="Time"
      {...rest}
      placeholder={placeholder}
      leading={<Clock size={16} aria-hidden="true" />}
    >
      {timesOfDay(step).map((time) => (
        <SelectItem key={time} value={time} className={styles.time}>
          {time}
        </SelectItem>
      ))}
    </Select>
  );
}

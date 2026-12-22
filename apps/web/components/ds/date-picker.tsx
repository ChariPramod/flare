'use client';

import { Calendar as CalendarIcon, Check, Clock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Calendar, RangeCalendar } from './calendar';
import styles from './date-picker.module.css';
import {
  formatDay,
  formatRange,
  localToday,
  rangePresets,
  timesOfDay,
  type DayRange,
} from './dates';
import { focusSource } from './input-source';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import popup from './popup.module.css';
import { Select, SelectItem, type SelectProps } from './select';
import { useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';
import { TimeField, type TimeFieldProps } from './time-field';

export { Calendar, RangeCalendar } from './calendar';
export type { DayRange } from './dates';

type TriggerProps = {
  id?: string;
  label?: string;
  placeholder?: string;
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
};
type LimitProps = {
  min?: string;
  max?: string;
  today?: string;
  marked?: string[];
  markedLabel?: string;
};

function DateField({
  text,
  open,
  onOpenChange,
  id,
  label = 'Date',
  placeholder,
  size = 'md',
  tone = 'well',
  invalid,
  disabled,
  className = '',
  children,
}: TriggerProps & {
  text: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const control = useField({ id, invalid });
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        {...focusSource}
        id={control.id}
        data-slot="date-picker"
        data-size={size}
        data-tone={tone}
        data-empty={!text || undefined}
        data-invalid={control.invalid || undefined}
        data-disabled={disabled || undefined}
        disabled={disabled}
        aria-label={control.labelId ? undefined : `${label}, ${text ?? placeholder}`}
        aria-labelledby={control.labelId && `${control.labelId} ${control.id}-value`}
        aria-describedby={control.describedBy}
        className={`${field.box} ${styles.trigger} ${className}`}
      >
        <CalendarIcon size={16} aria-hidden="true" />
        <span id={`${control.id}-value`} className={styles.value}>
          {text ?? placeholder}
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
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function DatePicker({
  value,
  onValueChange,
  min,
  max,
  today,
  marked,
  markedLabel,
  placeholder = 'Pick a date',
  ...trigger
}: TriggerProps &
  LimitProps & {
    value: string | null;
    onValueChange: (day: string) => void;
  }) {
  const [open, setOpen] = useState(false);
  return (
    <DateField
      {...trigger}
      placeholder={placeholder}
      text={value && formatDay(value)}
      open={open}
      onOpenChange={setOpen}
    >
      <Calendar
        value={value}
        min={min}
        max={max}
        today={today}
        marked={marked}
        markedLabel={markedLabel}
        onValueChange={(day) => {
          onValueChange(day);
          setOpen(false);
        }}
      />
    </DateField>
  );
}

export function RangePresets({
  value,
  onValueChange,
  today = localToday(),
  min,
  max,
}: Pick<LimitProps, 'min' | 'max' | 'today'> & {
  value: DayRange | null;
  onValueChange: (range: DayRange) => void;
}) {
  return (
    <div role="group" aria-label="Often used" data-slot="range-presets" className={styles.presets}>
      {rangePresets(today, min, max).map(({ label, range }) => {
        const chosen = value?.start === range.start && value.end === range.end;
        return (
          <button
            key={label}
            type="button"
            aria-pressed={chosen}
            className={`${popup.row} ${styles.preset}`}
            onClick={() => onValueChange(range)}
          >
            <span className={popup.text}>{label}</span>
            <span className={popup.end}>{chosen && <Check size={16} aria-hidden="true" />}</span>
          </button>
        );
      })}
    </div>
  );
}

export function DateRangePicker({
  value,
  onValueChange,
  min,
  max,
  today,
  marked,
  markedLabel,
  label = 'Dates',
  placeholder = 'Pick dates',
  ...trigger
}: TriggerProps &
  LimitProps & {
    value: DayRange | null;
    onValueChange: (range: DayRange) => void;
  }) {
  const [open, setOpen] = useState(false);
  const choose = (range: DayRange) => {
    onValueChange(range);
    setOpen(false);
  };
  return (
    <DateField
      {...trigger}
      label={label}
      placeholder={placeholder}
      text={value && formatRange(value)}
      open={open}
      onOpenChange={setOpen}
    >
      <div className={styles.split}>
        <RangePresets value={value} min={min} max={max} today={today} onValueChange={choose} />
        <RangeCalendar
          value={value}
          min={min}
          max={max}
          today={today}
          marked={marked}
          markedLabel={markedLabel}
          onValueChange={choose}
        />
      </div>
    </DateField>
  );
}

export function DateTimeField({
  day,
  time,
  onDayChange,
  onTimeChange,
  id,
  invalid,
  disabled,
  size,
  tone,
  hourCycle,
  step,
  label = 'Date',
  timeLabel = 'Time',
  className = '',
  ...limits
}: LimitProps &
  Omit<TriggerProps, 'placeholder'> &
  Pick<TimeFieldProps, 'hourCycle' | 'step'> & {
    day: string | null;
    time: string | null;
    onDayChange: (day: string) => void;
    onTimeChange: (time: string | null) => void;
    timeLabel?: string;
  }) {
  const control = useField({ id, invalid });
  const shared = { invalid: control.invalid, disabled, size, tone };
  return (
    <div data-slot="date-time" className={`${styles.pair} ${className}`}>
      <DatePicker
        {...shared}
        {...limits}
        id={control.id}
        label={label}
        value={day}
        onValueChange={onDayChange}
      />
      <TimeField
        {...shared}
        id={`${control.id}-time`}
        label={timeLabel}
        hourCycle={hourCycle}
        step={step}
        value={time}
        onValueChange={onTimeChange}
      />
    </div>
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

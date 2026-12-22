'use client';

import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IconButton } from './button';
import styles from './date-picker.module.css';
import {
  addMonths,
  bandEdges,
  clampDay,
  dayForKey,
  formatFullDay,
  formatMonth,
  localToday,
  monthNames,
  monthOf,
  monthWeeks,
  orderRange,
  type DayRange,
} from './dates';

const weekdays = [
  ['Mon', 'Monday'],
  ['Tue', 'Tuesday'],
  ['Wed', 'Wednesday'],
  ['Thu', 'Thursday'],
  ['Fri', 'Friday'],
  ['Sat', 'Saturday'],
  ['Sun', 'Sunday'],
] as const;

const monthSteps: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -3,
  ArrowDown: 3,
  PageUp: -12,
  PageDown: 12,
};

type Limits = {
  min?: string;
  max?: string;
  today?: string;
  marked?: string[];
  markedLabel?: string;
};

function Days({
  start,
  chosen,
  range = null,
  min,
  max,
  today = localToday(),
  marked = [],
  markedLabel = 'has items',
  onPick,
  onReach,
}: Limits & {
  start: string;
  chosen: string[];
  range?: DayRange | null;
  onPick: (day: string) => void;
  onReach?: (day: string | null) => void;
}) {
  const [cursor, setCursor] = useState(() => clampDay(start, min, max));
  const [jumping, setJumping] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const month = monthOf(cursor);
  const year = cursor.slice(0, 4);
  const allowed = (day: string) => (!min || day >= min) && (!max || day <= max);
  const open = (name: string) => (!min || name >= monthOf(min)) && (!max || name <= monthOf(max));

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    root.current?.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]')?.focus();
  }, [cursor, jumping]);

  const reach = (next: string, focus = false) => {
    const target = clampDay(next, min, max);
    moved.current = focus && target !== cursor;
    setCursor(target);
    if (focus) onReach?.(target);
  };
  const jump = (next: boolean) => {
    moved.current = document.documentElement.dataset.input === 'keyboard' || !next;
    setJumping(next);
  };
  const onDayKey = (event: KeyboardEvent) => {
    const next = dayForKey(cursor, event.key);
    if (!next) return;
    event.preventDefault();
    reach(
      event.shiftKey && event.key.startsWith('Page')
        ? addMonths(cursor, event.key === 'PageUp' ? -12 : 12)
        : next,
      true,
    );
  };
  const onMonthKey = (event: KeyboardEvent) => {
    const by = monthSteps[event.key];
    if (!by) return;
    event.preventDefault();
    reach(addMonths(cursor, by), true);
  };
  const by = jumping ? 12 : 1;
  const name = jumping ? 'year' : 'month';
  const blocked = (sign: 1 | -1) => {
    const next = monthOf(addMonths(`${month}-01`, sign * by));
    return jumping
      ? !(!min || next.slice(0, 4) >= min.slice(0, 4)) ||
          !(!max || next.slice(0, 4) <= max.slice(0, 4))
      : !open(next);
  };

  return (
    <div ref={root} data-slot="calendar" className={styles.calendar}>
      <div className={styles.header}>
        <button
          type="button"
          data-slot="calendar-title"
          aria-expanded={jumping}
          aria-label={`${jumping ? year : formatMonth(month)}, choose a month and year`}
          className={styles.title}
          onClick={() => jump(!jumping)}
        >
          <span>{jumping ? year : formatMonth(month)}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <span aria-live="polite" className="visually-hidden">
          {jumping ? year : formatMonth(month)}
        </span>
        <IconButton
          label={`Previous ${name}`}
          size="xs"
          disabled={blocked(-1)}
          onClick={() => reach(addMonths(cursor, -by))}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={`Next ${name}`}
          size="xs"
          disabled={blocked(1)}
          onClick={() => reach(addMonths(cursor, by))}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </IconButton>
      </div>
      <div className={styles.page}>
        <div
          role="grid"
          aria-label={formatMonth(month)}
          aria-multiselectable={range !== null || undefined}
          inert={jumping}
          data-hidden={jumping || undefined}
          className={styles.grid}
          onKeyDown={onDayKey}
          onPointerLeave={() => onReach?.(null)}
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
              {week.map((day) => {
                if (monthOf(day) !== month) {
                  return (
                    <span key={day} role="gridcell" className={styles.cell}>
                      <span aria-hidden="true" className={styles.outside}>
                        {Number(day.slice(8))}
                      </span>
                    </span>
                  );
                }
                const band = bandEdges(day, range);
                const selected = chosen.includes(day);
                const dotted = marked.includes(day);
                return (
                  <span
                    key={day}
                    role="gridcell"
                    aria-selected={selected || band !== null}
                    data-from={band?.from}
                    data-to={band?.to}
                    className={styles.cell}
                  >
                    <button
                      type="button"
                      tabIndex={day === cursor && !jumping ? 0 : -1}
                      aria-label={`${formatFullDay(day)}${dotted ? `, ${markedLabel}` : ''}`}
                      aria-current={day === today ? 'date' : undefined}
                      data-selected={selected || undefined}
                      data-marked={dotted || undefined}
                      disabled={!allowed(day)}
                      className={styles.day}
                      onPointerEnter={() => onReach?.(day)}
                      onClick={() => {
                        setCursor(day);
                        onPick(day);
                      }}
                    >
                      {Number(day.slice(8))}
                    </button>
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        {jumping && (
          <div
            role="grid"
            aria-label={`Months of ${year}`}
            className={styles.months}
            onKeyDown={onMonthKey}
          >
            {[0, 3, 6, 9].map((first) => (
              <div key={first} role="row" className={styles.monthRow}>
                {monthNames.slice(first, first + 3).map(({ short, full }, index) => {
                  const value = `${year}-${String(first + index + 1).padStart(2, '0')}`;
                  return (
                    <span key={value} role="gridcell" aria-selected={value === month}>
                      <button
                        type="button"
                        tabIndex={value === month ? 0 : -1}
                        aria-label={`${full} ${year}`}
                        aria-current={value === monthOf(today) ? 'date' : undefined}
                        data-selected={value === month || undefined}
                        disabled={!open(value)}
                        className={styles.monthButton}
                        onClick={() => {
                          setCursor(
                            clampDay(
                              value === month
                                ? cursor
                                : addMonths(
                                    cursor,
                                    Number(value.slice(5)) - Number(month.slice(5)),
                                  ),
                              min,
                              max,
                            ),
                          );
                          jump(false);
                        }}
                      >
                        {short}
                      </button>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function Calendar({
  value,
  onValueChange,
  ...limits
}: Limits & {
  value: string | null;
  onValueChange: (day: string) => void;
}) {
  const today = limits.today ?? localToday();
  return (
    <Days {...limits} start={value ?? today} chosen={value ? [value] : []} onPick={onValueChange} />
  );
}

export function RangeCalendar({
  value,
  onValueChange,
  ...limits
}: Limits & {
  value: DayRange | null;
  onValueChange: (range: DayRange) => void;
}) {
  const today = limits.today ?? localToday();
  const [first, setFirst] = useState<string | null>(null);
  const [reached, setReached] = useState<string | null>(null);
  const shown = first ? orderRange(first, reached ?? first) : value;
  return (
    <>
      <Days
        {...limits}
        start={value?.end ?? today}
        chosen={first ? [first] : value ? [value.start, value.end] : []}
        range={shown}
        onReach={setReached}
        onPick={(day) => {
          if (!first) {
            setFirst(day);
            setReached(day);
          } else {
            setFirst(null);
            onValueChange(orderRange(first, day));
          }
        }}
      />
      <span role="status" className="visually-hidden">
        {first && `From ${formatFullDay(first)}. Now choose the last day.`}
      </span>
    </>
  );
}

'use client';

import { CalendarClock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '../../../components/ds/button';
import { Calendar, DatePicker, TimeSelect } from '../../../components/ds/date-picker';
import {
  DateRangePicker,
  DateTimeField,
  RangeCalendar,
  RangePresets,
  type DayRange,
} from '../../../components/ds/date-picker';
import { formatDay } from '../../../components/ds/dates';
import popup from '../../../components/ds/popup.module.css';
import { Field } from '../../../components/ds/text-field';
import { TimeField } from '../../../components/ds/time-field';
import { Specimen, State } from '../specimen';
import { Both } from './inputs-both';
import styles from './inputs.module.css';

export const today = '2026-12-22';
const marked = ['2026-12-10', '2026-12-15', '2026-12-24', '2026-12-28', '2027-01-04'];
const popupMotion =
  'in 150ms ease-panel from scale 0.96 · out 120ms ease-soft · at once from the keyboard';
const wide = (children: ReactNode) => <div className={styles.wide}>{children}</div>;

function Day({
  start = null,
  ...rest
}: { start?: string | null } & Partial<Parameters<typeof DatePicker>[0]>) {
  const [value, setValue] = useState(start);
  return <DatePicker value={value} onValueChange={setValue} min={today} today={today} {...rest} />;
}
function Month({ start, ...rest }: { start: string | null; min?: string; max?: string }) {
  const [value, setValue] = useState<string | null>(start);
  return (
    <Calendar
      value={value}
      onValueChange={setValue}
      today={today}
      marked={marked}
      markedLabel="has campaigns"
      {...rest}
    />
  );
}
function Range({
  start = null,
  ...rest
}: {
  start?: DayRange | null;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [value, setValue] = useState(start);
  return (
    <DateRangePicker value={value} onValueChange={setValue} today={today} max={today} {...rest} />
  );
}
function MonthRange() {
  const [value, setValue] = useState<DayRange | null>({ start: '2026-12-08', end: '2026-12-23' });
  return <RangeCalendar value={value} onValueChange={setValue} today={today} />;
}
function Presets() {
  const [value, setValue] = useState<DayRange | null>({ start: '2026-12-16', end: today });
  return <RangePresets value={value} onValueChange={setValue} today={today} max={today} />;
}
function Time({
  start = '14:30',
  ...rest
}: { start?: string | null } & Partial<Parameters<typeof TimeField>[0]>) {
  const [value, setValue] = useState<string | null>(start);
  return <TimeField value={value} onValueChange={setValue} hourCycle={24} {...rest} />;
}
function When() {
  const [day, setDay] = useState<string | null>('2026-12-24');
  const [time, setTime] = useState<string | null>('14:30');
  const passed = day === today && time !== null && time < '10:00';
  return (
    <Field
      label="Schedule for"
      help="Your time zone, UTC+0."
      error={passed && 'That time has passed.'}
    >
      <DateTimeField
        day={day}
        time={time}
        onDayChange={setDay}
        onTimeChange={setTime}
        min={today}
        today={today}
        marked={marked}
        markedLabel="has campaigns"
        label="Schedule for"
      />
    </Field>
  );
}

const often = [
  { label: 'Tomorrow', day: '2026-12-23', time: '09:00' },
  { label: 'Thursday', day: '2026-12-24', time: '14:30' },
  { label: 'Monday', day: '2026-12-28', time: '09:00' },
];
function SendLater() {
  const [day, setDay] = useState('2026-12-24');
  const [time, setTime] = useState<string | null>('14:30');
  const [pickedAt, setPickedAt] = useState(0);
  return (
    <div className={styles.later}>
      <div className={styles.laterTop}>
        <div className={styles.laterMonth}>
          <Calendar
            key={pickedAt}
            value={day}
            onValueChange={setDay}
            min={today}
            today={today}
            marked={marked}
            markedLabel="has campaigns"
          />
        </div>
        <div className={styles.laterSide}>
          <div role="group" aria-label="Often used">
            <p className={popup.label}>Often used</p>
            {often.map((choice) => (
              <button
                key={choice.label}
                type="button"
                aria-pressed={choice.day === day && choice.time === time}
                className={`${popup.row} ${styles.often}`}
                onClick={() => {
                  setDay(choice.day);
                  setTime(choice.time);
                  setPickedAt(pickedAt + 1);
                }}
              >
                <span className={popup.text}>{choice.label}</span>
                <span className={styles.oftenTime}>{choice.time}</span>
              </button>
            ))}
          </div>
          <Field label="Time" help="Your time zone, UTC+0" className={styles.laterTime}>
            <TimeField value={time} onValueChange={setTime} hourCycle={24} />
          </Field>
        </div>
      </div>
      <div className={styles.laterFoot}>
        <span className={styles.leaves}>
          <CalendarClock size={16} aria-hidden="true" />
          {time ? `Leaves ${formatDay(day).slice(0, -6)} at ${time}` : 'Choose a time'}
        </span>
        <span className={styles.laterActions}>
          <Button size="sm" variant="ghost">
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={!time}>
            Schedule
          </Button>
        </span>
      </div>
    </div>
  );
}

export function DateSpecimens() {
  return (
    <>
      <Specimen
        title="Date picker"
        description="Arrow keys move by day and week, Page Up and Page Down by month, with Shift by year. Press the month name to jump. A dot marks a day that has campaigns."
        motion={popupMotion}
      >
        <State label="Empty, live">
          {wide(<Day marked={marked} markedLabel="has campaigns" />)}
        </State>
        <State label="Chosen">{wide(<Day start="2026-12-24" />)}</State>
        <State label="With a time list">
          <div className={`${styles.when} ${styles.zone}`}>
            <Day start="2026-12-24" />
            <TimeSelect defaultValue="14:30" />
          </div>
        </State>
        <State label="Hover" force="hover">
          {wide(<Day />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Day />)}
        </State>
        <State label="Invalid">{wide(<Day invalid />)}</State>
        <State label="Disabled">{wide(<Day disabled start="2026-12-24" />)}</State>
        <Both>
          <div className={styles.month}>
            <Month start="2026-12-24" min="2026-12-07" max="2027-06-30" />
          </div>
        </Both>
      </Specimen>

      <Specimen
        title="Date range"
        description="Press the first day, then the last. The band follows the pointer or the arrow keys. The three ranges on the side fill it in one press."
        motion={popupMotion}
      >
        <State label="Empty, live">{wide(<Range />)}</State>
        <State label="Chosen">{wide(<Range start={{ start: '2026-11-23', end: today }} />)}</State>
        <State label="Invalid">{wide(<Range invalid />)}</State>
        <State label="Disabled">
          {wide(<Range disabled start={{ start: '2026-12-16', end: today }} />)}
        </State>
        <Both>
          <div className={styles.month}>
            <MonthRange />
          </div>
        </Both>
        <State label="Often used ranges">
          <Presets />
        </State>
      </Specimen>

      <Specimen
        title="Time field"
        description="Type it and it moves on by itself. Up and down change a part, left and right move between parts. The clock, or Alt and Down, opens a list."
        motion={popupMotion}
      >
        <State label="24 hours, live">{wide(<Time />)}</State>
        <State label="AM and PM">{wide(<Time hourCycle={12} />)}</State>
        <State label="Your locale">{wide(<Time hourCycle={undefined} />)}</State>
        <State label="Empty">{wide(<Time start={null} />)}</State>
        <State label="Hover" force="hover">
          {wide(<Time />)}
        </State>
        <State label="Too late">
          {wide(
            <Field label="Time" error="That time has passed.">
              <Time start="08:00" />
            </Field>,
          )}
        </State>
        <State label="Disabled">
          {wide(
            <Field label="Time" help="Choose a day first.">
              <Time disabled />
            </Field>,
          )}
        </State>
      </Specimen>

      <Specimen
        title="Schedule for"
        description="A day and a time as one field, and the panel behind Send later."
        motion={popupMotion}
        layout="block"
      >
        <div className={styles.schedule}>
          <When />
        </div>
        <Both stacked>
          <SendLater />
        </Both>
      </Specimen>
    </>
  );
}

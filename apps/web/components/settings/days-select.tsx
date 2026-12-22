'use client';
import { useState } from 'react';
import { NumberField } from '../ds/number-field';
import { Select, SelectItem } from '../ds/select';
import { Field } from '../ds/text-field';
import { daysText } from './retention';
import styles from './settings-parts.module.css';

const other = 'other';
const never = 'never';

export function DaysSelect({
  label,
  help,
  error,
  presets,
  max,
  neverLabel,
  value,
  disabled,
  onChange,
}: {
  label: string;
  help: string;
  error?: string;
  presets: number[];
  max: number;
  neverLabel: string;
  value: number | null;
  disabled: boolean;
  onChange: (days: number | null) => void;
}) {
  const [typing, setTyping] = useState(false);
  const offered = presets.filter((days) => days <= max);
  const custom = typing || (value !== null && !offered.includes(value));
  return (
    <div className={styles.pair}>
      <Field label={label} help={custom ? undefined : help} error={custom ? undefined : error}>
        <Select
          disabled={disabled}
          value={custom ? other : value === null ? never : String(value)}
          onValueChange={(next) => {
            setTyping(next === other);
            if (next === never) onChange(null);
            else if (next !== other) onChange(Number(next));
          }}
        >
          <SelectItem value={never}>{neverLabel}</SelectItem>
          {offered.map((days) => (
            <SelectItem key={days} value={String(days)}>
              {daysText(days)}
            </SelectItem>
          ))}
          <SelectItem value={other}>Another number of days</SelectItem>
        </Select>
      </Field>
      {custom && (
        <Field label="Number of days" help={`From 1 to ${max.toLocaleString('en')}.`} error={error}>
          <NumberField
            min={1}
            max={max}
            unit="days"
            value={value}
            disabled={disabled}
            onValueChange={onChange}
          />
        </Field>
      )}
    </div>
  );
}

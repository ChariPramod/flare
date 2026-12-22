'use client';

import { NumberField } from '../ds/number-field';
import { Select, SelectItem } from '../ds/select';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import styles from './step-form.module.css';
import { units, type Step } from './steps';

export type Values = Record<string, unknown>;
export type StepProps = { step: Step; disabled: boolean; onChange: (values: Values) => void };

export const text = (value: unknown) => (typeof value === 'string' ? value : '');
export const isObject = (value: unknown): value is Values =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function without(values: Values, ...names: string[]) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));
}
export const put = (values: Values, name: string, value: unknown) =>
  value === '' || value === null || value === undefined
    ? without(values, name)
    : { ...values, [name]: value };

export function TextControl({
  step,
  disabled,
  onChange,
  name,
  label,
  help,
  placeholder,
  mono,
  optional,
}: StepProps & {
  name: string;
  label: string;
  help?: string;
  placeholder?: string;
  mono?: boolean;
  optional?: boolean;
}) {
  return (
    <Field label={label} help={help} optional={optional}>
      <Input
        value={text(step.controlValues[name])}
        placeholder={placeholder}
        mono={mono}
        disabled={disabled}
        autoComplete="off"
        spellCheck={!mono}
        onChange={(event) => onChange(put(step.controlValues, name, event.target.value))}
      />
    </Field>
  );
}

export function MessageControl({
  step,
  disabled,
  onChange,
  label = 'Message',
  mono = false,
}: StepProps & { label?: string; mono?: boolean }) {
  return (
    <Field label={label}>
      <Textarea
        value={text(step.controlValues.body)}
        maxHeight={320}
        className={mono ? styles.code : undefined}
        spellCheck={!mono}
        disabled={disabled}
        onChange={(event) => onChange({ ...step.controlValues, body: event.target.value })}
      />
    </Field>
  );
}

export function LengthControl({ step, disabled, onChange, label }: StepProps & { label: string }) {
  const { amount, unit } = step.controlValues;
  const chosen = units.find((name) => name === unit) ?? 'seconds';
  return (
    <Field label={label}>
      <span className={styles.length}>
        <NumberField
          min={1}
          value={typeof amount === 'number' ? amount : Number(amount) || null}
          disabled={disabled}
          onValueChange={(value) =>
            onChange({ ...put(step.controlValues, 'amount', value), unit: chosen })
          }
        />
        <Select
          id={`${step.stepId}-unit`}
          aria-label="Unit of time"
          value={chosen}
          disabled={disabled}
          onValueChange={(value) => onChange({ ...step.controlValues, unit: value })}
        >
          {units.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </Select>
      </span>
    </Field>
  );
}

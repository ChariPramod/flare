'use client';

import { Minus, Plus } from 'lucide-react';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { IconButton } from './button';
import styles from './number-field.module.css';
import { fitNumber, parseNumber, showNumber, stepNumber } from './numbers';
import { FieldBox, useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';

export function NumberField({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  unit,
  id,
  name,
  placeholder,
  size = 'md',
  tone = 'well',
  invalid,
  disabled = false,
  readOnly = false,
  className = '',
  'aria-label': label,
}: {
  value: number | null;
  onValueChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: ReactNode;
  id?: string;
  name?: string;
  placeholder?: string;
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const control = useField({ id, invalid });
  const [text, setText] = useState<string | null>(null);
  const rules = { min, max, step };
  const locked = disabled || readOnly;
  const draft = text === null ? value : parseNumber(text);
  const unitId = `${control.id}-unit`;

  const settle = () => {
    if (text === null) return;
    const read = parseNumber(text);
    if (read !== null) onValueChange(fitNumber(read, rules));
    else if (!text.trim()) onValueChange(null);
    setText(null);
  };
  const move = (by: number) => {
    setText(null);
    onValueChange(stepNumber(draft, by, rules));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (locked || event.nativeEvent.isComposing) return;
    const many = event.shiftKey ? 10 : 1;
    if (event.key === 'ArrowUp') move(many);
    else if (event.key === 'ArrowDown') move(-many);
    else if (event.key === 'PageUp') move(10);
    else if (event.key === 'PageDown') move(-10);
    else {
      if (event.key === 'Enter') settle();
      return;
    }
    event.preventDefault();
  };
  const button = (by: 1 | -1) => (
    <IconButton
      label={by > 0 ? 'More' : 'Less'}
      size="xs"
      tabIndex={-1}
      aria-controls={control.id}
      disabled={
        disabled ||
        (draft !== null && (by > 0 ? draft >= (max ?? Infinity) : draft <= (min ?? -Infinity)))
      }
      onClick={() => move(by)}
    >
      {by > 0 ? <Plus size={14} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
    </IconButton>
  );

  return (
    <FieldBox
      data-slot="number-field"
      size={size}
      tone={tone}
      invalid={control.invalid}
      disabled={disabled}
      readOnly={readOnly}
      className={`${styles.box} ${className}`}
    >
      <input
        id={control.id}
        role="spinbutton"
        type="text"
        inputMode={Number.isInteger(step) ? 'numeric' : 'decimal'}
        autoComplete="off"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={draft ?? undefined}
        aria-invalid={control.invalid || undefined}
        aria-describedby={
          [control.describedBy, unit && unitId].filter(Boolean).join(' ') || undefined
        }
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        value={text ?? showNumber(value, step)}
        className={field.control}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const read = parseNumber(next);
          if (read !== null && read === fitNumber(read, rules)) onValueChange(read);
        }}
        onBlur={settle}
        onKeyDown={onKeyDown}
      />
      {name && <input type="hidden" name={name} value={value ?? ''} disabled={disabled} />}
      {unit && (
        <span id={unitId} data-slot="number-unit" className={`${field.trailing} ${styles.unit}`}>
          {unit}
        </span>
      )}
      {!readOnly && (
        <span data-slot="number-steps" className={styles.steps}>
          {button(-1)}
          {button(1)}
        </span>
      )}
    </FieldBox>
  );
}

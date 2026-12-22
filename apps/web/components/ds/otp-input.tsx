'use client';

import { useRef, useState } from 'react';
import { focusSource } from './input-source';
import styles from './otp-input.module.css';
import { useField } from './text-field';

export function OtpInput({
  value,
  onValueChange,
  onComplete,
  length = 6,
  id,
  label = 'Six-digit code',
  name,
  invalid,
  disabled = false,
  autoFocus,
  className = '',
}: {
  value: string;
  onValueChange: (value: string) => void;
  onComplete?: (value: string) => void;
  length?: number;
  id?: string;
  label?: string;
  name?: string;
  invalid?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const input = useRef<HTMLInputElement>(null);
  const [all, setAll] = useState(false);
  const active = Math.min(value.length, length - 1);

  const change = (text: string) => {
    const next = text.replace(/\D/g, '').slice(0, length);
    if (next === value) return;
    onValueChange(next);
    if (next.length === length) onComplete?.(next);
  };
  const keepCaretAtEnd = () => {
    const element = input.current!;
    const { selectionStart, selectionEnd, value: text } = element;
    const whole = text !== '' && selectionStart === 0 && selectionEnd === text.length;
    setAll(whole);
    if (!whole && (selectionStart !== text.length || selectionEnd !== text.length)) {
      element.setSelectionRange(text.length, text.length);
    }
  };

  return (
    <span
      {...focusSource}
      data-slot="otp-input"
      data-invalid={control.invalid || undefined}
      data-disabled={disabled || undefined}
      data-all={all || undefined}
      className={`${styles.root} ${className}`}
    >
      <input
        ref={input}
        id={control.id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern={`[0-9]{${length}}`}
        aria-label={control.labelId ? undefined : label}
        aria-invalid={control.invalid || undefined}
        aria-describedby={control.describedBy}
        disabled={disabled}
        autoFocus={autoFocus}
        value={value}
        className={styles.input}
        onChange={(event) => change(event.target.value)}
        onSelect={keepCaretAtEnd}
        onBlur={() => setAll(false)}
      />
      {Array.from({ length }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          data-slot="otp-cell"
          data-active={index === active || undefined}
          data-empty={!value[index] || undefined}
          className={styles.cell}
        >
          {value[index]}
        </span>
      ))}
    </span>
  );
}

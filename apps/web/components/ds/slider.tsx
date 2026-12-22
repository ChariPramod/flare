'use client';

import type { ComponentProps, CSSProperties } from 'react';
import { focusSource } from './input-source';
import { useField } from './text-field';
import styles from './slider.module.css';

export function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  valueText,
  id,
  disabled,
  className = '',
  'aria-describedby': describedBy,
  ...rest
}: Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'min' | 'max' | 'step' | 'onChange' | 'size'
> & {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  valueText?: string;
}) {
  const control = useField({ id, describedBy });
  const share = max > min ? Math.min(Math.max((value - min) / (max - min), 0), 1) : 0;
  return (
    <span
      {...focusSource}
      data-slot="slider"
      data-disabled={disabled || undefined}
      className={`${styles.root} ${className}`}
      style={{ '--share': share } as CSSProperties}
    >
      <span aria-hidden="true" className={styles.track}>
        <span className={styles.fill} />
      </span>
      <input
        {...rest}
        id={control.id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={valueText}
        aria-describedby={control.describedBy}
        className={styles.input}
        onChange={(event) => onValueChange(event.target.valueAsNumber)}
      />
    </span>
  );
}

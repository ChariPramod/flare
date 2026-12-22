'use client';

import * as Primitive from '@radix-ui/react-checkbox';
import type { ComponentProps } from 'react';
import {
  ChoiceGroupBody,
  ChoiceRow,
  groupClass,
  useChoiceNames,
  useGroupNames,
  type ChoiceGroupText,
  type ChoiceText,
} from './choice-row';
import styles from './checkbox.module.css';

export type CheckedState = Primitive.CheckedState;

export function Checkbox({
  label,
  description,
  invalid,
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'children' | 'asChild'> &
  ChoiceText & { invalid?: boolean }) {
  const names = useChoiceNames({ label, description });
  const box = (
    <Primitive.Root
      data-slot="checkbox"
      data-invalid={invalid || undefined}
      aria-invalid={invalid || undefined}
      {...(label === undefined ? undefined : names)}
      {...rest}
      className={`${styles.box} ${label === undefined ? className : ''}`}
    >
      <span className={styles.fill}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path className={styles.check} d="M4.6 8.3 7 10.7l4.5-5" pathLength={1} />
          <path className={styles.dash} d="M4.75 8h6.5" pathLength={1} />
        </svg>
      </span>
    </Primitive.Root>
  );
  if (label === undefined) return box;
  return (
    <ChoiceRow
      label={label}
      description={description}
      names={names}
      disabled={rest.disabled}
      className={className}
    >
      {box}
    </ChoiceRow>
  );
}

export function CheckboxGroup({
  legend,
  help,
  error,
  orientation,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'div'>, 'role'> &
  ChoiceGroupText & { orientation?: 'horizontal' | 'vertical' }) {
  const names = useGroupNames({ legend, help, error });
  return (
    <div
      role="group"
      data-slot="checkbox-group"
      data-invalid={Boolean(error) || undefined}
      {...names}
      {...rest}
      className={`${groupClass} ${className}`}
    >
      <ChoiceGroupBody
        legend={legend}
        help={help}
        error={error}
        names={names}
        orientation={orientation}
      >
        {children}
      </ChoiceGroupBody>
    </div>
  );
}

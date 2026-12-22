'use client';

import * as Primitive from '@radix-ui/react-radio-group';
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
import styles from './radio.module.css';

export function RadioGroup({
  legend,
  help,
  error,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'asChild'> & ChoiceGroupText) {
  const names = useGroupNames({ legend, help, error });
  return (
    <Primitive.Root
      data-slot="radio-group"
      data-invalid={Boolean(error) || undefined}
      aria-invalid={Boolean(error) || undefined}
      {...names}
      {...rest}
      className={`${groupClass} ${className}`}
    >
      <ChoiceGroupBody
        legend={legend}
        help={help}
        error={error}
        names={names}
        orientation={rest.orientation}
      >
        {children}
      </ChoiceGroupBody>
    </Primitive.Root>
  );
}

export function Radio({
  label,
  description,
  invalid,
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Item>, 'children' | 'asChild'> &
  ChoiceText & { invalid?: boolean }) {
  const names = useChoiceNames({ label, description });
  const circle = (
    <Primitive.Item
      data-slot="radio"
      data-invalid={invalid || undefined}
      {...(label === undefined ? undefined : names)}
      {...rest}
      className={`${styles.circle} ${label === undefined ? className : ''}`}
    >
      <span className={styles.fill} />
    </Primitive.Item>
  );
  if (label === undefined) return circle;
  return (
    <ChoiceRow
      label={label}
      description={description}
      names={names}
      disabled={rest.disabled}
      className={className}
    >
      {circle}
    </ChoiceRow>
  );
}

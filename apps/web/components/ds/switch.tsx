'use client';

import * as Primitive from '@radix-ui/react-switch';
import type { ComponentProps, ReactNode } from 'react';
import { ChoiceRow, useChoiceNames, type ChoiceText } from './choice-row';
import styles from './switch.module.css';

export function Switch({
  label,
  description,
  error,
  invalid = Boolean(error),
  size = 'md',
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'children' | 'asChild'> &
  ChoiceText & { size?: 'sm' | 'md'; invalid?: boolean; error?: ReactNode }) {
  const names = useChoiceNames({ label, description: error || description });
  const track = (
    <Primitive.Root
      data-slot="switch"
      data-size={size}
      data-invalid={invalid || undefined}
      aria-invalid={invalid || undefined}
      {...(label === undefined ? undefined : names)}
      {...rest}
      className={`${styles.track} ${label === undefined ? className : ''}`}
    >
      <Primitive.Thumb data-slot="switch-thumb" className={styles.thumb} />
    </Primitive.Root>
  );
  if (label === undefined) return track;
  return (
    <ChoiceRow
      label={label}
      description={description}
      error={error}
      names={names}
      side="end"
      size={size}
      disabled={rest.disabled}
      className={className}
    >
      {track}
    </ChoiceRow>
  );
}

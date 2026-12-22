'use client';

import * as Primitive from '@radix-ui/react-switch';
import type { ComponentProps } from 'react';
import { ChoiceRow, useChoiceNames, type ChoiceText } from './choice-row';
import styles from './switch.module.css';

export function Switch({
  label,
  description,
  size = 'md',
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'children' | 'asChild'> &
  ChoiceText & { size?: 'sm' | 'md' }) {
  const names = useChoiceNames({ label, description });
  const track = (
    <Primitive.Root
      data-slot="switch"
      data-size={size}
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

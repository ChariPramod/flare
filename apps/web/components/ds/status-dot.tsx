import type { ComponentProps } from 'react';
import styles from './status-dot.module.css';

export type DotTone = 'sage' | 'amber' | 'red' | 'blue' | 'faint';

export type StatusDotProps = Omit<ComponentProps<'span'>, 'children'> & {
  tone?: DotTone;
  label?: string;
};

export function StatusDot({ tone = 'faint', label, className = '', ...rest }: StatusDotProps) {
  return (
    <span
      {...rest}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-slot="status-dot"
      data-tone={tone}
      className={`${styles.dot} ${className}`}
    />
  );
}

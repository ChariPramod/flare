import type { ComponentProps, ReactNode } from 'react';
import styles from './badge.module.css';

export type Tone = 'neutral' | 'sage' | 'amber' | 'red' | 'blue';

export type BadgeProps = ComponentProps<'span'> & {
  tone?: Tone;
  variant?: 'soft' | 'solid' | 'outline';
  dot?: boolean;
  icon?: ReactNode;
};

export function Badge({
  tone = 'neutral',
  variant = 'soft',
  dot = false,
  icon,
  className = '',
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      {...rest}
      data-slot="badge"
      data-tone={tone}
      data-variant={variant}
      data-dot={dot || undefined}
      className={`${styles.badge} ${className}`}
    >
      {dot && <span data-slot="badge-dot" aria-hidden="true" className={styles.dot} />}
      {icon && (
        <span data-slot="badge-icon" aria-hidden="true" className={styles.icon}>
          {icon}
        </span>
      )}
      {children}
    </span>
  );
}

export type StatusPillProps = ComponentProps<'span'> & {
  tone?: Tone;
  live?: boolean;
};

export function StatusPill({
  tone = 'neutral',
  live = false,
  className = '',
  children,
  ...rest
}: StatusPillProps) {
  return (
    <span
      {...rest}
      data-slot="status-pill"
      data-tone={tone}
      data-variant="soft"
      data-live={live || undefined}
      className={`${styles.badge} ${styles.pill} ${className}`}
    >
      <span data-slot="status-pill-dot" aria-hidden="true" className={styles.dot} />
      {children}
    </span>
  );
}

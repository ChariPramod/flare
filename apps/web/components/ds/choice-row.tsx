import { useId, type ReactNode } from 'react';
import styles from './choice-row.module.css';

export type ChoiceText = { label?: ReactNode; description?: ReactNode };

export function useChoiceNames({ label, description }: ChoiceText) {
  const id = useId();
  return {
    'aria-labelledby': label === undefined ? undefined : `${id}-label`,
    'aria-describedby': description === undefined ? undefined : `${id}-description`,
  };
}

export function ChoiceRow({
  label,
  description,
  error,
  names,
  side = 'start',
  size,
  disabled,
  className = '',
  children,
}: ChoiceText & {
  error?: ReactNode;
  names: ReturnType<typeof useChoiceNames>;
  side?: 'start' | 'end';
  size?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      data-slot="choice-row"
      data-side={side}
      data-size={size}
      data-disabled={disabled || undefined}
      className={`${styles.row} ${className}`}
    >
      <span className={styles.control}>{children}</span>
      <span className={styles.text}>
        <span id={names['aria-labelledby']} data-slot="choice-label" className={styles.label}>
          {label}
        </span>
        {(description !== undefined || error) && (
          <span
            id={names['aria-describedby']}
            data-slot="choice-description"
            data-invalid={Boolean(error) || undefined}
            aria-live={side === 'end' ? 'polite' : undefined}
            className={styles.description}
          >
            {error || description}
          </span>
        )}
      </span>
    </label>
  );
}

export type ChoiceGroupText = { legend?: ReactNode; help?: ReactNode; error?: ReactNode };

export function useGroupNames({ legend, help, error }: ChoiceGroupText) {
  const id = useId();
  return {
    'aria-labelledby': legend === undefined ? undefined : `${id}-legend`,
    'aria-describedby': help === undefined && !error ? undefined : `${id}-message`,
  };
}

export const groupClass = styles.group!;

export function ChoiceGroupBody({
  legend,
  help,
  error,
  names,
  orientation = 'vertical',
  children,
}: ChoiceGroupText & {
  names: ReturnType<typeof useGroupNames>;
  orientation?: 'horizontal' | 'vertical';
  children: ReactNode;
}) {
  return (
    <>
      {legend !== undefined && (
        <span id={names['aria-labelledby']} data-slot="group-legend" className={styles.legend}>
          {legend}
        </span>
      )}
      <div data-slot="group-options" data-orientation={orientation} className={styles.options}>
        {children}
      </div>
      {names['aria-describedby'] && (
        <p
          id={names['aria-describedby']}
          data-slot="group-message"
          aria-live="polite"
          className={styles.message}
        >
          {error || help}
        </p>
      )}
    </>
  );
}

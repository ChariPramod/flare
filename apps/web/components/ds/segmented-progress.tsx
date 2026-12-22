import type { ComponentProps } from 'react';
import styles from './segmented-progress.module.css';

export type SegmentedProgressProps = Omit<ComponentProps<'div'>, 'children'> & {
  label: string;
  done: number;
  total: number;
};

export function SegmentedProgress({
  label,
  done,
  total,
  className = '',
  ...rest
}: SegmentedProgressProps) {
  const stateOf = (index: number) => {
    if (index < done) return 'done';
    return index === done ? 'current' : 'rest';
  };
  return (
    <div
      {...rest}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total} done`}
      data-slot="segmented-progress"
      className={`${styles.root} ${className}`}
    >
      <div className={styles.head}>
        <span data-slot="segmented-progress-label" className={styles.label}>
          {label}
        </span>
        <span data-slot="segmented-progress-value" className={styles.value}>
          {done} of {total}
        </span>
      </div>
      <div className={styles.segments}>
        {Array.from({ length: total }, (_, index) => (
          <span key={index} data-state={stateOf(index)} className={styles.segment} />
        ))}
      </div>
    </div>
  );
}

import { Check } from 'lucide-react';
import type { ComponentProps, CSSProperties } from 'react';
import type { Tone } from './badge';
import { AnimatedNumber, formatNumber } from './motion';
import styles from './progress.module.css';

export function quotaTone(value: number, max: number): Tone {
  const share = value / max;
  if (share >= 0.95) return 'red';
  return share >= 0.8 ? 'amber' : 'sage';
}

export type ProgressProps = Omit<ComponentProps<'div'>, 'children'> & {
  label: string;
  value?: number;
  max?: number;
  size?: 'sm' | 'md';
  tone?: Tone | 'quota';
  labelled?: boolean;
  unit?: 'count' | 'percent';
};

export function Progress({
  label,
  value,
  max = 100,
  size = 'md',
  tone = 'neutral',
  labelled = false,
  unit = 'count',
  className = '',
  ...rest
}: ProgressProps) {
  const known = value !== undefined;
  const current = Math.min(Math.max(value ?? 0, 0), max);
  const share = max > 0 ? current / max : 0;
  const percent = Math.round(share * 100);
  const quota = tone === 'quota';
  const finished = known && !quota && share === 1;
  const bar = (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={known ? 0 : undefined}
      aria-valuemax={known ? max : undefined}
      aria-valuenow={known ? current : undefined}
      aria-valuetext={
        known
          ? unit === 'percent'
            ? `${percent}%`
            : `${formatNumber(current)} of ${formatNumber(max)}`
          : undefined
      }
      data-slot="progress-track"
      className={styles.track}
    >
      <span
        data-slot="progress-fill"
        className={styles.fill}
        style={{ '--share': share, '--cap': Math.max(share, 0.02) } as CSSProperties}
      />
    </div>
  );
  return (
    <div
      {...rest}
      data-slot="progress"
      data-size={size}
      data-quota={tone === 'quota' || undefined}
      data-tone={tone === 'quota' ? quotaTone(current, max) : tone}
      data-state={known ? 'determinate' : 'indeterminate'}
      className={`${styles.root} ${className}`}
    >
      {labelled && (
        <div data-slot="progress-label" className={styles.label} aria-hidden="true">
          <span>{label}</span>
          {!known && <span className={styles.value}>no estimate</span>}
          {known && (
            <span className={styles.value} data-finished={finished || undefined}>
              {finished && <Check size={14} strokeWidth={2} className={styles.check} />}
              {unit === 'percent' ? (
                <AnimatedNumber value={percent} unit="%" motion="change" />
              ) : (
                <>
                  <AnimatedNumber value={current} motion="change" />
                  <span className={styles.max}>
                    {quota ? ' / ' : ' of '}
                    {formatNumber(max)}
                  </span>
                </>
              )}
            </span>
          )}
        </div>
      )}
      {bar}
    </div>
  );
}

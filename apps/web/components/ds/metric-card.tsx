'use client';

import { useId, type ReactNode } from 'react';
import { StatusPill, type Tone } from './badge';
import { Card } from './card';
import { FirstCount } from './chart/first-count';
import { useDraw } from './chart/motion';
import { clamp } from './chart/scale';
import { vars } from './chart/parts';
import { durations } from './motion';
import styles from './metric-card.module.css';

export type MetricCardProps = {
  label: string;
  status: { tone: Tone; text: string; live?: boolean };
  value: number;
  decimals?: number;
  unit?: string;
  share: number;
  note?: ReactNode;
  limit?: ReactNode;
  figures?: { label: string; value: string; tone?: Tone }[];
  className?: string;
};

export function MetricCard({
  label,
  status,
  value,
  decimals = 0,
  unit,
  share,
  note,
  limit,
  figures = [],
  className = '',
}: MetricCardProps) {
  const id = useId();
  const { ref, draw } = useDraw<HTMLElement>(durations[6]);
  return (
    <Card
      ref={ref}
      data-draw={draw}
      role="group"
      aria-labelledby={id}
      className={`${styles.card} ${className}`}
    >
      <header>
        <h3 id={id}>{label}</h3>
        <StatusPill tone={status.tone} live={status.live}>
          {status.text}
        </StatusPill>
      </header>
      <FirstCount
        draw={draw}
        value={value}
        decimals={decimals}
        unit={unit}
        className={styles.value}
        unitClassName={styles.unit}
      />
      <div
        className={styles.line}
        data-tone={status.tone}
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(clamp(share, 0, 1) * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        style={vars({ '--left': `${(1 - clamp(share, 0, 1)) * 100}%` })}
      >
        <i />
      </div>
      {(note || limit) && (
        <p className={styles.notes}>
          <span>{note}</span>
          <span>{limit}</span>
        </p>
      )}
      {figures.length > 0 && (
        <dl className={styles.figures}>
          {figures.map((figure) => (
            <div key={figure.label}>
              <dt>{figure.label}</dt>
              <dd data-tone={figure.tone}>{figure.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

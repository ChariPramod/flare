'use client';
import { useState } from 'react';
import styles from './bars.module.css';

export type Bar = { value: number; title: string; tick?: string };

export function BarHistogram({
  bars,
  highlight,
  summary,
  start,
  end,
}: {
  bars: Bar[];
  highlight: number;
  summary: string;
  start: string;
  end: string;
}) {
  const [pointed, setPointed] = useState<number>();
  const top = Math.max(1, ...bars.map((bar) => bar.value));
  const bar = pointed === undefined ? undefined : bars[pointed];
  return (
    <div className={styles.chart}>
      <div
        className={styles.bars}
        role="img"
        aria-label={summary}
        data-pointed={bar ? '' : undefined}
        onPointerLeave={() => setPointed(undefined)}
      >
        {bars.map(({ value, title }, index) => (
          <span
            key={title}
            data-on={index === pointed || undefined}
            data-none={value === 0 || undefined}
            data-top={index === highlight || undefined}
            onPointerEnter={() => setPointed(index)}
          >
            <i style={{ height: value ? `${Math.max(8, (value / top) * 100)}%` : undefined }} />
          </span>
        ))}
      </div>
      <div className={styles.axis} aria-hidden="true">
        {bars.map(({ tick }, index) => tick && <span key={index}>{tick}</span>)}
      </div>
      <div className={styles.caption}>
        <span>{bar?.title ?? start}</span>
        <span>{bar ? '' : end}</span>
      </div>
    </div>
  );
}

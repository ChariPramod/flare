'use client';

import { useId } from 'react';
import { durations } from '../motion';
import { Curve, Fade } from './curve';
import { useExplore } from './explore';
import { useDraw, useWidth } from './motion';
import { Stage, vars, type SeriesColor } from './parts';
import { clamp, spread } from './scale';
import styles from './chart.module.css';

export type SparklineProps = {
  values: number[];
  label: string;
  color?: SeriesColor;
  height?: number;
  area?: boolean;
  onPoint?: (index: number | null) => void;
  describe?: (index: number) => string;
  className?: string;
};

export function Sparkline({
  values,
  label,
  color = 'sage',
  height = 40,
  area = true,
  onPoint,
  describe,
  className = '',
}: SparklineProps) {
  const id = useId();
  const count = values.length;
  const { ref, draw } = useDraw<HTMLDivElement>(durations[6]);
  const { ref: widthRef, width } = useWidth<HTMLDivElement>();
  const low = Math.min(...values);
  const range = Math.max(...values) - low;
  const [top, foot] = [6, height - (area ? 10 : 6)];
  const y = (value: number) => (range ? foot - ((value - low) / range) * (foot - top) : height / 2);
  const step = width / Math.max(count - 1, 1);
  const xs = spread(count, width);
  const point = useExplore({
    columns: count,
    rows: 0,
    locate: (x) => ({ column: clamp(Math.round(x / step), 0, count - 1), row: null }),
    onChange: onPoint,
  });
  const x = xs[point.column] ?? 0;
  const reach = Math.max(step, 12);
  const picture = (
    <div
      ref={widthRef}
      className={styles.marks}
      data-shown={point.shown || undefined}
      data-color={color}
    >
      <div className={styles.uncover}>
        <svg
          className={styles.curves}
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <Fade id={`${id}fade`} />
          </defs>
          <g className={styles.series}>
            <g className={styles.dimmed}>
              <Curve
                id={`${id}line`}
                heights={values.map(y)}
                base={height}
                fill={area ? `url(#${id}fade)` : undefined}
              />
            </g>
          </g>
        </svg>
        <svg
          className={`${styles.curves} ${styles.bright}`}
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          style={vars({
            '--from': `${Math.max(x - reach, -20)}px`,
            '--to': `${Math.max(width - x - reach, -20)}px`,
          })}
        >
          <use href={`#${id}line`} />
        </svg>
      </div>
      {onPoint && (
        <div
          className={styles.cursor}
          data-shown={point.shown || undefined}
          style={vars({ '--x': `${Math.round(x)}px` })}
          aria-hidden="true"
        >
          <i className={styles.hairline} />
          <i
            className={styles.dot}
            style={vars({ '--y': `${y(values[point.column] ?? low).toFixed(1)}px` })}
          />
        </div>
      )}
    </div>
  );
  return (
    <div
      ref={ref}
      data-slot="sparkline"
      className={`${styles.sparkline} ${className}`}
      data-draw={draw}
      style={vars({ '--plot-height': `${height}px` })}
      {...(onPoint ? {} : { role: 'img', 'aria-label': label })}
    >
      {onPoint ? (
        <Stage
          label={label}
          spoken={describe?.(point.column) ?? ''}
          point={point}
          {...point.handlers}
        >
          {picture}
        </Stage>
      ) : (
        picture
      )}
    </div>
  );
}

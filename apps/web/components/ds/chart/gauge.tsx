'use client';

import { useId, useRef } from 'react';
import { durations } from '../motion';
import { FirstCount } from './first-count';
import { formatFull } from './format';
import { useDraw, useMorph } from './motion';
import { vars } from './parts';
import { clamp } from './scale';
import styles from './chart.module.css';

const [width, thickness] = [200, 14];
const radius = (width - thickness) / 2;
const length = Math.PI * radius;
const arc = `M${thickness / 2},${width / 2}A${radius},${radius},0,0,1,${width - thickness / 2},${width / 2}`;

export type GaugeProps = {
  name: string;
  value: number;
  limit: number;
  watch?: number;
  max?: number;
  decimals?: number;
  unit?: string;
  className?: string;
};

export function gaugeColor(value: number, limit: number, watch: number) {
  return value >= limit ? 'red' : value >= watch ? 'amber' : 'sage';
}

export function Gauge({
  name,
  value,
  limit,
  watch = limit * 0.6,
  max = limit * 1.5,
  decimals = 1,
  unit = '%',
  className = '',
}: GaugeProps) {
  const id = useId();
  const { ref, draw } = useDraw<HTMLDivElement>(durations[6]);
  const path = useRef<SVGPathElement>(null);
  const color = gaugeColor(value, limit, watch);
  useMorph(
    [clamp(value / max, 0, 1)],
    ([share = 0]) => {
      path.current!.setAttribute('stroke-dasharray', `${share * length} ${length * 2}`);
      path.current!.style.opacity = share > 0 ? '1' : '0';
    },
    { enter: draw },
  );
  const text = (number: number) => `${formatFull(number)}${unit}`;
  const words = { sage: 'Within the limit', amber: 'Close to the limit', red: 'Over the limit' };
  return (
    <div
      ref={ref}
      data-slot="gauge"
      data-color={color}
      className={`${styles.gauge} ${className}`}
      role="meter"
      aria-labelledby={id}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      aria-valuetext={`${text(value)}. ${words[color]} of ${text(limit)}`}
    >
      <div className={styles.dial} aria-hidden="true">
        <svg width={width} height={width / 2 + thickness / 2}>
          <path d={arc} className={styles.track} strokeWidth={thickness} />
          <path ref={path} d={arc} className={styles.reading} strokeWidth={thickness} />
          <line
            className={styles.limit}
            x1={-5}
            x2={thickness + 5}
            y1={width / 2}
            y2={width / 2}
            style={vars({ '--turn': `${(limit / max) * 180}deg` })}
          />
        </svg>
        <FirstCount
          draw={draw}
          value={value}
          decimals={decimals}
          unit={unit}
          className={styles.gaugeValue}
          unitClassName={styles.unit}
        />
      </div>
      <strong id={id}>{name}</strong>
      <span className={styles.verdict} aria-hidden="true">
        <i />
        {words[color]} of {text(limit)}
      </span>
    </div>
  );
}

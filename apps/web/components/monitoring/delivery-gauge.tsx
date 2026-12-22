'use client';
import { useRef } from 'react';
import { FirstCount } from '../ds/chart/first-count';
import { formatRate } from '../ds/chart/format';
import { useDraw, useMorph } from '../ds/chart/motion';
import { vars } from '../ds/chart/parts';
import { clamp } from '../ds/chart/scale';
import { durations } from '../ds/motion';
import styles from './delivery-gauge.module.css';

const [width, thickness] = [246, 14];
const middle = width / 2;
const radius = (width - thickness) / 2;
const length = Math.PI * radius;
const arc = `M${thickness / 2},${middle}A${radius},${radius},0,0,1,${width - thickness / 2},${middle}`;
const ticks = Array.from({ length: 21 }, (_, index) => index / 20);

export function DeliveryGauge({ value, target }: { value: number; target: number }) {
  const { ref, draw } = useDraw<HTMLDivElement>(durations[6]);
  const path = useRef<SVGPathElement>(null);
  const low = value >= 90 ? 90 : 0;
  const share = (number: number) => clamp((number - low) / (100 - low), 0, 1);
  const tone = value >= target ? 'sage' : value >= target - 3 ? 'amber' : 'red';
  useMorph(
    [share(value)],
    ([shown = 0]) => {
      path.current!.setAttribute('stroke-dasharray', `${shown * length} ${length * 2}`);
      path.current!.style.opacity = shown > 0 ? '1' : '0';
    },
    { enter: draw },
  );
  return (
    <div
      ref={ref}
      className={styles.gauge}
      data-tone={tone}
      role="meter"
      aria-label="Delivery rate"
      aria-valuemin={low}
      aria-valuemax={100}
      aria-valuenow={clamp(value, low, 100)}
      aria-valuetext={`${formatRate(value)}, target ${target}%`}
    >
      <div aria-hidden="true">
        <svg viewBox={`0 0 ${width} ${middle + thickness / 2}`}>
          {ticks.map((turn) => (
            <line
              key={turn}
              className={styles.tick}
              x1={26}
              x2={turn % 0.25 === 0 ? 34 : 31}
              y1={middle}
              y2={middle}
              transform={`rotate(${turn * 180} ${middle} ${middle})`}
            />
          ))}
          <path d={arc} className={styles.track} strokeWidth={thickness} />
          <path ref={path} d={arc} className={styles.reading} strokeWidth={thickness} />
          <line
            className={styles.target}
            x1={-1}
            x2={thickness + 1}
            y1={middle}
            y2={middle}
            style={vars({ '--turn': `${share(target) * 180}deg` })}
          />
        </svg>
        <div className={styles.words}>
          <FirstCount
            draw={draw}
            value={value}
            decimals={value === 100 ? 0 : 1}
            unit="%"
            className={styles.value}
          />
          <span>target {target}%</span>
        </div>
        <span className={styles.low}>{low}%</span>
        <span className={styles.high}>100%</span>
      </div>
    </div>
  );
}

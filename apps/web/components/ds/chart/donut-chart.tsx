'use client';

import { useRef } from 'react';
import { durations } from '../motion';
import { useExplore } from './explore';
import { FirstCount } from './first-count';
import { counts, formatRate, type NumberStyle } from './format';
import { useDraw, useMorph } from './motion';
import { EmptyPlot, Figure, Stage, vars, type FigureProps, type SeriesColor } from './parts';
import styles from './chart.module.css';

export type Slice = { key: string; name: string; value: number; color: SeriesColor };
const size = 176;
const thickness = 18;
const radius = (size - thickness) / 2;
const around = 2 * Math.PI * radius;
const gap = 4;

function sliceAt(x: number, y: number, slices: Slice[], total: number) {
  const [dx, dy] = [x - size / 2, y - size / 2];
  const distance = Math.hypot(dx, dy);
  if (distance > size / 2 + 4 || distance < size / 2 - thickness - 8) return null;
  let left = ((Math.atan2(dy, dx) / (2 * Math.PI) + 1.25) % 1) * total;
  const column = slices.findIndex(({ value }) => (left -= value) < 0);
  return column < 0 ? null : { column, row: null };
}

export function DonutChart({
  slices,
  unit,
  numbers = counts,
  empty = 'Nothing to show yet.',
  ...figure
}: Omit<FigureProps, 'loading'> & { slices: Slice[]; unit: string; numbers?: NumberStyle }) {
  const total = slices.reduce((sum, { value }) => sum + value, 0);
  const rows = slices.map(({ name, value }) => [
    name,
    numbers.full(value),
    formatRate(total ? (value / total) * 100 : 0),
  ]);
  return (
    <Figure
      {...figure}
      kind="donut"
      table={total ? { corner: 'Part', columns: [unit, 'Share'], rows } : undefined}
    >
      {total ? (
        <Ring name={figure.name} slices={slices} total={total} unit={unit} numbers={numbers} />
      ) : (
        <div className={styles.body} style={vars({ '--plot-height': `${size}px` })}>
          <EmptyPlot>{empty}</EmptyPlot>
        </div>
      )}
    </Figure>
  );
}

function Ring({
  name,
  slices,
  total,
  unit,
  numbers,
}: {
  name: string;
  slices: Slice[];
  total: number;
  unit: string;
  numbers: NumberStyle;
}) {
  const { ref, draw } = useDraw<HTMLDivElement>(durations[6]);
  const svg = useRef<SVGSVGElement>(null);
  const point = useExplore({
    columns: slices.length,
    rows: 0,
    locate: (x, y) => sliceAt(x, y, slices, total),
  });
  useMorph(
    slices.map(({ value }) => value / total),
    (shares) => {
      let start = 0;
      svg.current!.querySelectorAll('circle').forEach((circle, index) => {
        const length = (shares[index] ?? 0) * around;
        const seen = Math.max(length - (slices.length > 1 ? gap : 0), length > 0.5 ? 1 : 0);
        circle.setAttribute('stroke-dasharray', `${seen} ${around}`);
        circle.setAttribute('stroke-dashoffset', `${-start - gap / 2}`);
        start += length;
      });
    },
    { enter: draw },
  );
  const chosen = point.shown ? slices[point.column] : undefined;
  const share = (value: number) => formatRate((value / total) * 100);
  return (
    <div ref={ref} className={styles.donut} data-shown={point.shown || undefined}>
      <Stage
        label={name}
        point={point}
        className={styles.ring}
        spoken={
          chosen ? `${chosen.name} ${numbers.full(chosen.value)}, ${share(chosen.value)}` : ''
        }
        {...point.handlers}
      >
        <svg ref={svg} width={size} height={size} aria-hidden="true">
          {slices.map(({ key, color }, index) => (
            <circle
              key={key}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              strokeWidth={thickness}
              data-color={color}
              data-on={(point.shown && point.column === index) || undefined}
            />
          ))}
        </svg>
        <div className={styles.middle}>
          <FirstCount draw={draw} value={chosen?.value ?? total} className={styles.middleValue} />
          <span>{chosen?.name ?? unit}</span>
        </div>
      </Stage>
      <ul className={styles.parts}>
        {slices.map(({ key, name: part, value, color }, index) => (
          <li
            key={key}
            data-color={color}
            data-on={(point.shown && point.column === index) || undefined}
            onPointerEnter={() => point.pointAt({ column: index, row: null })}
            onPointerLeave={() => !point.pinned && point.letGo()}
          >
            <i aria-hidden="true" />
            <span>{part}</span>
            <b>{numbers.tooltip(value)}</b>
            <em>{share(value)}</em>
          </li>
        ))}
      </ul>
    </div>
  );
}

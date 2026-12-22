'use client';

import { useId, useRef } from 'react';
import { useDelayed } from '../delayed';
import { durations } from '../motion';
import { useExplore } from './explore';
import { counts, formatRate, type NumberStyle } from './format';
import { lineLength, useDraw, useMorph, useWidth } from './motion';
import {
  ChartTooltip,
  EmptyPlot,
  Figure,
  LoadingPlot,
  Stage,
  vars,
  type FigureProps,
} from './parts';
import { clamp, funnelPath } from './scale';
import styles from './chart.module.css';

export type FunnelStep = { name: string; value: number };
const halos = [14, 7, 0];

export function FunnelChart({
  steps,
  numbers = counts,
  height = 200,
  loading: pending = false,
  empty = 'Nothing to show yet.',
  ...figure
}: FigureProps & { steps: FunnelStep[]; numbers?: NumberStyle; height?: number }) {
  const held = useDelayed(pending);
  const loading = pending || held;
  const first = steps[0]?.value ?? 0;
  const share = (value: number, of: number | undefined) =>
    of ? formatRate((value / of) * 100) : '–';
  const table = {
    corner: 'Step',
    columns: ['People', 'Of the first step', 'Of the step before'],
    rows: steps.map(({ name, value }, index) => [
      name,
      numbers.full(value),
      share(value, first),
      share(value, steps[index - 1]?.value),
    ]),
  };
  return (
    <Figure {...figure} kind="funnel" loading={loading} table={first ? table : undefined}>
      <div
        className={`${styles.body} ${styles.funnelBody}`}
        style={vars({ '--plot-height': `${height}px` })}
      >
        {loading ? (
          <LoadingPlot shown={held} />
        ) : first ? (
          <Band {...{ steps, numbers, height, share }} name={figure.name} />
        ) : (
          <EmptyPlot>{empty}</EmptyPlot>
        )}
      </div>
    </Figure>
  );
}

function Band({
  name,
  steps,
  numbers,
  height,
  share,
}: {
  name: string;
  steps: FunnelStep[];
  numbers: NumberStyle;
  height: number;
  share: (value: number, of: number | undefined) => string;
}) {
  const id = useId();
  const layers = useRef<SVGGElement>(null);
  const { ref, draw } = useDraw<HTMLDivElement>(
    Math.max(lineLength, durations[3] + (steps.length - 1) * durations[1] + durations[2]),
  );
  const { ref: widthRef, width } = useWidth<HTMLDivElement>();
  const most = Math.max(...steps.map(({ value }) => value));
  const room = height - 2 * halos[0]!;
  const heights = steps.map(({ value }) => Math.max((value / most) * room, 3));
  useMorph(heights, (values) => {
    layers.current!.querySelectorAll('path').forEach((path, index) => {
      path.setAttribute('d', funnelPath(values, 100, height / 2, halos[index]));
    });
  });
  const wide = width / steps.length;
  const point = useExplore({
    columns: steps.length,
    rows: 0,
    locate: (x) => ({ column: clamp(Math.floor(x / wide), 0, steps.length - 1), row: null }),
  });
  const chosen = steps[point.column]!;
  const before = steps[point.column - 1];
  const rows = [
    { key: 'people', name: 'People', value: numbers.tooltip(chosen.value) },
    {
      key: 'first',
      name: `Of ${steps[0]!.name.toLowerCase()}`,
      value: share(chosen.value, steps[0]!.value),
    },
    ...(before && point.column > 1
      ? [
          {
            key: 'before',
            name: `Of ${before.name.toLowerCase()}`,
            value: share(chosen.value, before.value),
          },
        ]
      : []),
  ];
  return (
    <div ref={ref} className={styles.plot} data-draw={draw}>
      <Stage
        label={name}
        spoken={`${chosen.name}. ${rows.map((row) => `${row.name} ${row.value}`).join(', ')}`}
        point={point}
        {...point.handlers}
      >
        <div ref={widthRef} className={styles.marks} data-shown={point.shown || undefined}>
          <div className={styles.uncover} data-color="sage">
            <svg
              className={`${styles.curves} ${styles.funnel}`}
              viewBox={`0 0 100 ${height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <g ref={layers} id={id}>
                {halos.map((halo) => (
                  <path key={halo} data-halo={halo} />
                ))}
              </g>
            </svg>
            <svg
              className={`${styles.curves} ${styles.bright}`}
              viewBox={`0 0 100 ${height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              style={vars({
                '--from': `${wide * point.column}px`,
                '--to': `${wide * (steps.length - 1 - point.column)}px`,
              })}
            >
              <use href={`#${id}`} />
            </svg>
          </div>
          <div className={styles.steps} aria-hidden="true">
            {steps.map(({ name: step, value }, index) => {
              const fits = heights[index]! >= 56;
              return (
                <div
                  key={step}
                  data-on={(point.shown && point.column === index) || undefined}
                  data-above={!fits || undefined}
                  style={vars({
                    '--i': index,
                    '--lift': `${heights[index]! / 2 + halos[0]! + 6}px`,
                  })}
                >
                  <span>{share(value, steps[0]!.value)}</span>
                  <b>{numbers.full(value)}</b>
                </div>
              );
            })}
          </div>
        </div>
        <div className={styles.stepNames} aria-hidden="true">
          {steps.map(({ name: step, value }, index) => {
            const previous = steps[index - 1];
            return (
              <span key={step} data-on={(point.shown && point.column === index) || undefined}>
                {step}
                <small>
                  {previous ? share(value, previous.value) : 'Start'}
                  {previous && <i> of {previous.name.toLowerCase()}</i>}
                </small>
              </span>
            );
          })}
        </div>
        <ChartTooltip
          x={wide * (point.column + 0.5)}
          gap={48}
          high={width}
          point={point}
          title={chosen.name}
          rows={rows}
          valueChars={6}
        />
      </Stage>
    </div>
  );
}

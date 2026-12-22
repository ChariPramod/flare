'use client';

import { memo } from 'react';
import { useDelayed } from '../delayed';
import { useExplore } from './explore';
import { counts, type NumberStyle } from './format';
import { lineLength, useDraw, useWidth } from './motion';
import {
  ChartTooltip,
  EmptyPlot,
  Figure,
  LoadingPlot,
  Stage,
  vars,
  type FigureProps,
} from './parts';
import { clamp, heatCell, heatLevel } from './scale';
import styles from './chart.module.css';

const sizes = { sm: { cell: 6, gap: 2, radius: 2 }, md: { cell: 12, gap: 3, radius: 3 } };
export type HeatGridProps = FigureProps & {
  values: (number | null)[][];
  rows: string[];
  columns: string[];
  ticks: { column: number; text: string }[];
  title: (row: number, column: number) => string;
  unit: string;
  corner: string;
  numbers?: NumberStyle;
  size?: keyof typeof sizes;
};
type Shape = (typeof sizes)['sm'];

function Steps() {
  return (
    <p className={styles.heatSteps} aria-hidden="true">
      Fewer
      {[0, 1, 2, 3, 4].map((level) => (
        <i key={level} data-level={level} />
      ))}
      More
    </p>
  );
}

const Cells = memo(function Cells({
  values,
  max,
  first,
  count,
  shape: { cell, gap, radius },
}: {
  values: (number | null)[][];
  max: number;
  first: number;
  count: number;
  shape: Shape;
}) {
  return Array.from({ length: count }, (_, index) => (
    <g key={index} className={styles.heatColumn} style={vars({ '--i': index })}>
      {values.map((row, at) => {
        const value = row[first + index];
        if (value === null || value === undefined) return null;
        return (
          <rect
            key={at}
            x={index * (cell + gap)}
            y={at * (cell + gap)}
            width={cell}
            height={cell}
            rx={radius}
            data-level={heatLevel(value, max)}
          />
        );
      })}
    </g>
  ));
});

export function HeatGrid({
  values,
  rows,
  columns,
  title,
  corner,
  numbers = counts,
  size = 'md',
  loading: pending = false,
  empty = 'Nothing to show yet.',
  ticks,
  unit,
  ...figure
}: HeatGridProps) {
  const held = useDelayed(pending);
  const loading = pending || held;
  const max = Math.max(0, ...values.flatMap((row) => row.map((value) => value ?? 0)));
  const { cell, gap } = sizes[size];
  const high = rows.length * (cell + gap) - gap;
  const table = {
    corner,
    columns,
    rows: rows.map((row, at) => [
      row,
      ...columns.map((_, column) => {
        const value = values[at]?.[column];
        return value === null || value === undefined ? '–' : numbers.full(value);
      }),
    ]),
  };
  return (
    <Figure
      {...figure}
      kind="heat-grid"
      aside={figure.aside ?? (size === 'md' ? <Steps /> : undefined)}
      loading={loading}
      table={max > 0 && size === 'md' ? table : undefined}
    >
      {max > 0 && !loading ? (
        <Squares
          {...{ values, rows, columns, ticks, title, unit, numbers, size, max }}
          name={figure.name}
        />
      ) : (
        <div className={styles.body} style={vars({ '--plot-height': `${high}px` })}>
          {loading ? <LoadingPlot shown={held} /> : <EmptyPlot>{empty}</EmptyPlot>}
        </div>
      )}
    </Figure>
  );
}

function Squares({
  name,
  values,
  rows,
  columns,
  ticks,
  title,
  unit,
  numbers = counts,
  size = 'md',
  max,
}: Omit<HeatGridProps, 'corner' | 'summary'> & { max: number }) {
  const { ref: widthRef, width } = useWidth<HTMLDivElement>();
  const { cell, gap, radius } = sizes[size];
  const shape = { ...heatCell(width, columns.length, cell, gap), radius };
  const pitch = shape.cell + shape.gap;
  const { ref, draw } = useDraw<HTMLDivElement>(lineLength + columns.length * 12);
  const count = clamp(Math.floor((width + shape.gap) / pitch), 0, columns.length);
  const first = columns.length - count;
  const high = rows.length * pitch - shape.gap;
  const point = useExplore({
    columns: Math.max(count, 1),
    rows: rows.length,
    cells: true,
    locate: (x, y) => {
      const place = { column: Math.floor(x / pitch), row: Math.floor(y / pitch) };
      const inside = place.column < count && place.row < rows.length;
      const value = values[place.row]?.[first + place.column];
      return inside && value !== null && value !== undefined ? place : null;
    },
  });
  const row = point.row ?? 0;
  const column = Math.min(first + point.column, columns.length - 1);
  const value = values[row]?.[column] ?? null;
  const text = value === null ? 'No data' : numbers.tooltip(value);
  return (
    <div ref={ref} className={styles.heat} data-size={size} data-draw={draw}>
      {size === 'md' && (
        <div className={styles.heatRows} aria-hidden="true">
          {rows.map((label, index) => (
            <span
              key={label}
              data-on={(point.shown && row === index) || undefined}
              data-quiet={index % 2 === 1 || undefined}
              style={vars({ '--y': `${index * pitch + shape.cell / 2}px` })}
            >
              {label}
            </span>
          ))}
        </div>
      )}
      <div ref={widthRef} className={styles.heatMain}>
        <Stage
          label={name}
          spoken={`${title(row, column)}. ${text} ${unit}`}
          point={point}
          className={styles.heatStage}
          style={{ width: count * pitch - shape.gap, height: high }}
          {...point.handlers}
        >
          <svg
            width={Math.max(count * pitch - shape.gap, 0)}
            height={high}
            aria-hidden="true"
            data-shown={point.shown || undefined}
          >
            <g className={styles.cells}>
              <Cells {...{ values, max, first, count, shape }} />
            </g>
            {point.shown && value !== null && (
              <rect
                className={styles.pointed}
                x={point.column * pitch}
                y={row * pitch}
                width={shape.cell}
                height={shape.cell}
                rx={shape.radius}
                data-level={heatLevel(value, max)}
              />
            )}
          </svg>
          <ChartTooltip
            x={point.column * pitch + shape.cell / 2}
            y={row * pitch - 8}
            low={size === 'md' ? -40 : -12}
            high={Math.max(width, 168)}
            point={point}
            title={title(row, column)}
            rows={[{ key: 'value', name: unit, value: text }]}
            valueChars={numbers.tooltip(max).length}
          />
        </Stage>
        <div className={styles.heatFoot} aria-hidden="true">
          <div>
            {ticks
              .filter((tick) => tick.column >= first)
              .map((tick) => {
                const right = tick.column === columns.length - 1;
                const x = (tick.column - first) * pitch;
                return (
                  <span
                    key={tick.column}
                    style={
                      right ? { left: x + shape.cell, transform: 'translateX(-100%)' } : { left: x }
                    }
                  >
                    {tick.text}
                  </span>
                );
              })}
          </div>
          {size === 'sm' && <Steps />}
        </div>
      </div>
    </div>
  );
}

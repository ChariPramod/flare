'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useDelayed } from '../delayed';
import { useExplore, type Explored } from './explore';
import { counts, type NumberStyle } from './format';
import { useDraw, useWidth, type Draw } from './motion';
import {
  ChartTooltip,
  EmptyPlot,
  Figure,
  Legend,
  LoadingPlot,
  Stage,
  vars,
  type FigureProps,
  type Series,
  type TooltipRow,
} from './parts';
import { bands, clamp, labelStep, niceTicks, pieceAt, spread } from './scale';
import styles from './chart.module.css';

export type CartesianProps = FigureProps & {
  series: Series[];
  labels: string[];
  titles?: string[];
  pointName?: string;
  numbers?: NumberStyle;
  height?: number;
  picker?: ReactNode;
  onOpen?: (column: number, key: string | null) => void;
  openHint?: string;
};
export type Plot = {
  inset: number;
  width: number;
  height: number;
  band: number;
  centres: number[];
  y: (value: number) => number;
  perUnit: number;
  draw: Draw;
  point: Explored;
  hidden: string[];
  visible: Series[];
};

export const charWidth = 7.21;
const lineInset = 10;
const labelOverhang = 24;
const longest = (texts: string[]) => Math.max(1, ...texts.map((text) => text.length));

export function Cartesian({
  kind,
  layout,
  stacked = false,
  room = 8,
  drawLength,
  marks,
  overlay,
  name,
  summary,
  series,
  labels,
  titles = labels,
  pointName = 'Day',
  numbers = counts,
  height = 240,
  loading: pending = false,
  empty = 'Nothing to show yet.',
  className,
  value,
  aside,
  picker,
  onOpen,
  openHint = 'Click to open',
}: CartesianProps & {
  kind: string;
  layout: 'band' | 'line';
  stacked?: boolean;
  room?: number;
  drawLength: number;
  marks: (plot: Plot) => ReactNode;
  overlay?: (plot: Plot) => ReactNode;
}) {
  const held = useDelayed(pending);
  const loading = pending || held;
  const [hidden, setHidden] = useState<string[]>([]);
  const visible = series.filter(({ key }) => !hidden.includes(key));
  const count = labels.length;
  const blank = !loading && (!count || series.every(({ values }) => values.every((v) => !v)));
  const highest = (list: Series[]) =>
    stacked
      ? Math.max(
          0,
          ...labels.map((_, index) =>
            list.reduce((sum, item) => sum + (item.values[index] ?? 0), 0),
          ),
        )
      : Math.max(0, ...list.flatMap(({ values }) => values));
  const intervals = Math.max(2, Math.round(height / 60));
  const ticksFor = (list: Series[]) => niceTicks(highest(list), intervals, numbers.whole);
  const ticks = ticksFor(visible);
  const axisChars = longest([...ticksFor(series), ...ticks].map(numbers.axis));
  const toggle = (key: string) =>
    setHidden((now) =>
      now.includes(key)
        ? now.filter((item) => item !== key)
        : visible.length > 1
          ? [...now, key]
          : now,
    );
  const table = {
    corner: pointName,
    columns: series.map((item) => item.name),
    rows: titles.map((title, index) => [
      title,
      ...series.map(({ values }) => numbers.full(values[index] ?? 0)),
    ]),
  };
  const ready = !loading && !blank;
  const legend =
    aside ?? (series.length > 1 && <Legend series={series} hidden={hidden} onToggle={toggle} />);
  return (
    <Figure
      kind={kind}
      name={name}
      summary={summary}
      loading={loading}
      className={className}
      value={value}
      aside={
        picker ? (
          <div className={styles.pickers}>
            {legend}
            {picker}
          </div>
        ) : (
          legend
        )
      }
      table={ready ? table : undefined}
    >
      <div
        className={styles.body}
        style={vars({ '--plot-height': `${height}px`, '--axis-chars': axisChars })}
      >
        {ready ? (
          <PlotArea
            key="plot"
            {...{ name, series, visible, hidden, labels, titles, numbers, height, layout }}
            {...{ stacked, room, drawLength, marks, overlay, ticks, onOpen, openHint }}
          />
        ) : loading ? (
          <LoadingPlot shown={held} />
        ) : (
          <EmptyPlot>{empty}</EmptyPlot>
        )}
      </div>
    </Figure>
  );
}

function PlotArea({
  name,
  series,
  visible,
  hidden,
  labels,
  titles,
  numbers,
  height,
  layout,
  stacked,
  room,
  drawLength,
  marks,
  overlay,
  ticks,
  onOpen,
  openHint,
}: Required<
  Pick<CartesianProps, 'name' | 'series' | 'labels' | 'titles' | 'numbers' | 'height'>
> & {
  visible: Series[];
  hidden: string[];
  layout: 'band' | 'line';
  stacked: boolean;
  room: number;
  drawLength: number;
  marks: (plot: Plot) => ReactNode;
  overlay?: (plot: Plot) => ReactNode;
  ticks: number[];
  onOpen?: CartesianProps['onOpen'];
  openHint: string;
}) {
  const count = labels.length;
  const { ref: drawRef, draw } = useDraw<HTMLDivElement>(drawLength);
  const { ref: widthRef, width } = useWidth<HTMLDivElement>();
  const { band, start } = bands(width, count);
  const inset = layout === 'band' ? 0 : lineInset;
  const inner = Math.max(width - 2 * inset, 0);
  const spacing = layout === 'band' ? band : inner / Math.max(count - 1, 1);
  const centres =
    layout === 'band'
      ? labels.map((_, index) => start + band * (index + 0.5))
      : spread(count, inner).map((x) => x + inset);
  const top = ticks.at(-1)!;
  const perUnit = (height - room) / top;
  const columnAt = (x: number) =>
    clamp(
      layout === 'band' ? Math.floor((x - start) / band) : Math.round((x - inset) / spacing),
      0,
      count - 1,
    );
  const pointed = useRef<number | null>(null);
  const point = useExplore({
    columns: count,
    rows: visible.length,
    locate: (x, y) => {
      const column = columnAt(x);
      pointed.current = stacked ? pieceAt(visible, column, (height - y) / perUnit) : null;
      return { column, row: null };
    },
    onOpen:
      onOpen &&
      (({ column, row }) => {
        const piece = row ?? (point.keys ? null : pointed.current);
        onOpen(column, piece === null ? null : (visible[piece]?.key ?? null));
      }),
  });
  const y = (value: number) => height - value * perUnit;
  const plot: Plot = {
    ...{ width, height, inset, band: spacing, centres, y, perUnit, draw, point, hidden, visible },
  };

  const labelChars = longest(labels);
  const labelWidth = labelChars * charWidth;
  const step = width ? labelStep(spacing, labelWidth) : count;
  const pillWidth = Math.ceil(labels[point.column]!.length * charWidth) + 16;
  const left = (index: number, size: number) =>
    clamp(centres[index]! - size / 2, -labelOverhang, Math.max(0, width - size));
  const pillLeft = left(point.column, pillWidth);
  const covered = (index: number) => {
    const from = left(index, labelWidth);
    return point.shown && from < pillLeft + pillWidth + 4 && from + labelWidth > pillLeft - 4;
  };

  const column = point.column;
  const total = visible.reduce((sum, item) => sum + (item.values[column] ?? 0), 0);
  const rows: TooltipRow[] = visible.map((item, index) => ({
    key: item.key,
    name: item.name,
    color: item.color ?? 'sage',
    value: numbers.tooltip(item.values[column] ?? 0),
    chosen: point.row === index,
  }));
  if (stacked && visible.length > 1) {
    rows.push({ key: 'total', name: 'Total', value: numbers.tooltip(total) });
  }
  const valueChars = longest([
    numbers.tooltip(top),
    ...series.flatMap(({ values }) => values.map(numbers.tooltip)),
  ]);
  const chosen = point.row === null ? undefined : rows[point.row];
  const spoken = `${titles[column]}. ${(chosen ? [chosen] : rows)
    .map((row) => `${row.name} ${row.value}`)
    .join(', ')}${point.pinned ? '. Pinned' : ''}`;

  return (
    <div ref={drawRef} className={styles.plot} data-draw={draw}>
      <div className={styles.axis} aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} style={vars({ '--y': `${Math.round(y(tick))}px` })}>
            {numbers.axis(tick)}
          </span>
        ))}
      </div>
      <Stage label={name} spoken={spoken} point={point} opens={Boolean(onOpen)} {...point.handlers}>
        <div
          ref={widthRef}
          className={styles.marks}
          data-shown={point.shown || undefined}
          data-row={point.shown && point.row !== null ? '' : undefined}
        >
          <svg className={styles.grid} aria-hidden="true">
            {ticks.map((tick) => (
              <line
                key={tick}
                x1="0"
                x2="100%"
                y1="0.5"
                y2="0.5"
                style={vars({ '--y': `${Math.round(y(tick)) - (tick ? 0 : 1)}px` })}
              />
            ))}
          </svg>
          {width > 0 && marks(plot)}
          {width > 0 && overlay?.(plot)}
        </div>
        <div className={styles.labels} aria-hidden="true">
          {width > 0 &&
            labels.map(
              (label, index) =>
                index % step === 0 && (
                  <span
                    key={index}
                    data-covered={covered(index) || undefined}
                    style={vars({
                      '--x': `${Math.round(left(index, label.length * charWidth))}px`,
                    })}
                  >
                    {label}
                  </span>
                ),
            )}
          <span
            className={styles.pill}
            data-shown={point.shown || undefined}
            style={vars({ '--x': `${Math.round(pillLeft)}px`, '--width': `${pillWidth}px` })}
          >
            {labels[column]}
          </span>
        </div>
        <ChartTooltip
          x={centres[column] ?? 0}
          high={width}
          point={point}
          title={titles[column]!}
          rows={rows}
          valueChars={valueChars}
          hint={onOpen && openHint}
        />
      </Stage>
    </div>
  );
}

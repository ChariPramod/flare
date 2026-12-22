'use client';

import { ChevronRight } from 'lucide-react';
import {
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import type { Explored } from './explore';
import { tooltipPlace, type Side } from './scale';
import styles from './chart.module.css';

export type SeriesColor = 'sage' | 'amber' | 'ink' | 'quiet' | 'red' | 'blue';
export type Series = {
  key: string;
  name: string;
  values: number[];
  color?: SeriesColor;
  dashed?: boolean;
  total?: string;
};
export type NumbersTable = { corner: string; columns: string[]; rows: string[][] };

export const vars = (values: Record<`--${string}`, string | number>) => values as CSSProperties;

export function Legend({
  series,
  hidden,
  onToggle,
}: {
  series: Series[];
  hidden: string[];
  onToggle: (key: string) => void;
}) {
  return (
    <div className={styles.legend} data-slot="chart-legend" role="group" aria-label="Series">
      {series.map(({ key, name, color = 'sage', dashed, total }) => (
        <button
          key={key}
          type="button"
          className={styles.legendItem}
          aria-pressed={!hidden.includes(key)}
          onClick={() => onToggle(key)}
        >
          <i data-color={color} data-dashed={dashed || undefined} aria-hidden="true" />
          {name}
          {total !== undefined && <b>{total}</b>}
        </button>
      ))}
    </div>
  );
}

function Numbers({ name, table }: { name: string; table: NumbersTable }) {
  return (
    <details className={styles.numbers} data-slot="chart-numbers">
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        Show the numbers
      </summary>
      <div tabIndex={0} role="group" aria-label={`Numbers for ${name}`}>
        <table>
          <thead>
            <tr>
              <th scope="col">{table.corner}</th>
              {table.columns.map((column) => (
                <th scope="col" key={column}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(([title, ...cells], index) => (
              <tr key={index}>
                <th scope="row">{title}</th>
                {cells.map((cell, column) => (
                  <td key={column}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export type FigureProps = {
  name: string;
  summary: string;
  value?: ReactNode;
  aside?: ReactNode;
  loading?: boolean;
  empty?: ReactNode;
  className?: string;
};

export function Figure({
  name,
  summary,
  value,
  loading = false,
  aside,
  table,
  kind,
  className = '',
  children,
}: Omit<FigureProps, 'empty'> & {
  kind: string;
  table?: NumbersTable;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <figure
      data-slot="chart"
      data-kind={kind}
      className={`${styles.figure} ${className}`}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-summary`}
      aria-busy={loading || undefined}
    >
      <div className={styles.header}>
        <figcaption data-value={value !== undefined || undefined}>
          <strong id={`${id}-name`}>{name}</strong>
          <span>
            {value !== undefined && <b>{value}</b>}
            <span id={`${id}-summary`}>{summary}</span>
          </span>
        </figcaption>
        {aside}
      </div>
      {children}
      {table && !loading && <Numbers name={name} table={table} />}
    </figure>
  );
}

export type TooltipRow = {
  key: string;
  name: string;
  value: string;
  color?: SeriesColor;
  chosen?: boolean;
};

export function ChartTooltip({
  x,
  y,
  low = 0,
  high,
  gap,
  point,
  title,
  rows,
  valueChars,
  hint,
}: {
  x: number;
  y?: number;
  low?: number;
  high: number;
  gap?: number;
  point: Pick<Explored, 'shown' | 'pinned' | 'keys' | 'moved'>;
  title: string;
  rows: TooltipRow[];
  valueChars: number;
  hint?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const side = useRef<Side>('right');
  useLayoutEffect(() => {
    const element = ref.current!;
    if (!point.shown) return;
    const size = element.offsetWidth;
    if (y !== undefined) {
      const left = Math.round(Math.max(low, Math.min(high - size, x - size / 2)));
      element.style.transform = `translate(${left}px, calc(${Math.round(y)}px - 100%))`;
      return;
    }
    const place = tooltipPlace(x, size, low, high, point.moved ? side.current : 'right', gap);
    side.current = place.side;
    element.style.transform = `translate(${place.left}px, 0%)`;
  });
  return (
    <div
      ref={ref}
      data-slot="chart-tooltip"
      className={styles.tooltip}
      data-shown={point.shown || undefined}
      data-pinned={(point.shown && point.pinned) || undefined}
      data-glide={(point.shown && point.moved && !point.keys) || undefined}
      style={vars({ '--value-chars': valueChars })}
      aria-hidden="true"
    >
      <p>{title}</p>
      <ul>
        {rows.map(({ key, name, value, color, chosen }) => (
          <li key={key} data-chosen={chosen || undefined}>
            {color && <i data-color={color} />}
            <span>{name}</span>
            <b>{value}</b>
          </li>
        ))}
      </ul>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Stage({
  label,
  spoken,
  point,
  opens = false,
  className = '',
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  label: string;
  spoken: string;
  opens?: boolean;
  point: Pick<Explored, 'shown' | 'keys'>;
}) {
  return (
    <div
      {...rest}
      role="application"
      aria-roledescription="chart"
      aria-label={`${label}. Use the arrow keys to read each point${opens ? ', and Enter to open it' : ''}.`}
      data-opens={opens || undefined}
      tabIndex={0}
      data-slot="chart-stage"
      className={`${styles.stage} ${className}`}
    >
      {children}
      <span className="visually-hidden" aria-live="polite">
        {point.shown && point.keys ? spoken : ''}
      </span>
    </div>
  );
}

export function EmptyPlot({ children }: { children: ReactNode }) {
  return (
    <div className={styles.empty} data-slot="chart-empty">
      <p>{children}</p>
    </div>
  );
}

const ghost = [38, 52, 44, 61, 70, 58, 74, 66, 49, 57, 78, 84, 69, 72];
export function LoadingPlot({ shown }: { shown: boolean }) {
  return (
    <div
      className={styles.loading}
      data-slot="chart-loading"
      data-shown={shown || undefined}
      role="status"
    >
      <span className="visually-hidden">{shown ? 'Loading' : ''}</span>
      {ghost.map((height, index) => (
        <i key={index} style={vars({ '--height': `${height}%` })} />
      ))}
    </div>
  );
}

'use client';

import { useId } from 'react';
import { Cartesian, charWidth, type CartesianProps, type Plot } from './cartesian';
import { counts } from './format';
import { barsLength, staggerFor } from './motion';
import { vars } from './parts';
import { clamp, stackHeights } from './scale';
import styles from './chart.module.css';

export type BarChartProps = CartesianProps & { totals?: boolean; highlight?: number };

export function BarChart({ totals = false, highlight, ...props }: BarChartProps) {
  const id = useId();
  const numbers = props.numbers ?? counts;
  const count = props.labels.length;
  const stacked = props.series.length > 1;

  const columns = ({ height, band, centres, perUnit, point, hidden, visible }: Plot) => {
    const bar = clamp(Math.round(band * 0.66), Math.min(band, 2), 36);
    const radius = Math.min(4, bar / 2);
    return props.labels.map((_, index) => {
      const heights = stackHeights(
        props.series.map(({ key, values }) => (hidden.includes(key) ? 0 : (values[index] ?? 0))),
        perUnit,
      );
      const x = Math.floor(centres[index]! - bar / 2);
      const pieces = props.series.map((item, order) => {
        const below = heights.slice(0, order).filter(Boolean);
        const under = below.reduce((sum, value) => sum + value + 1.5, 0);
        return {
          item,
          own: heights[order]!,
          top: heights[order] ? under + heights[order]! : under,
        };
      });
      const last = pieces.findLastIndex(({ own }) => own > 0);
      return (
        <g
          key={index}
          className={styles.column}
          data-on={(point.shown && point.column === index) || undefined}
          style={vars({ '--i': index })}
        >
          {pieces.toReversed().map(({ item, own, top }) => {
            const order = props.series.indexOf(item);
            const flat = order !== last;
            const color = index === highlight && !stacked ? 'amber' : (item.color ?? 'sage');
            return (
              <g
                key={item.key}
                className={styles.bar}
                data-color={color}
                data-chosen={
                  (point.row !== null && visible[point.row]?.key === item.key) || undefined
                }
                style={vars({
                  '--y': `${stacked ? height - top : Math.round(height - top)}px`,
                  '--base': `${height + 2}px`,
                })}
              >
                {stacked && flat && (
                  <rect
                    className={styles.gap}
                    x={x - 1}
                    y={-1.5}
                    width={bar + 2}
                    height={height + 2}
                  />
                )}
                <rect
                  x={x}
                  width={bar}
                  height={height + radius}
                  rx={flat ? 0 : radius}
                  opacity={own || !stacked ? undefined : 0}
                  fill={stacked ? undefined : `url(#${id}${color})`}
                />
              </g>
            );
          })}
        </g>
      );
    });
  };

  return (
    <Cartesian
      {...props}
      kind="bar"
      layout="band"
      stacked={stacked}
      room={totals ? 24 : 8}
      drawLength={barsLength(count)}
      marks={(plot) => (
        <svg
          className={styles.bars}
          aria-hidden="true"
          style={vars({ '--stagger': `${staggerFor(count)}ms` })}
        >
          {!stacked && (
            <defs>
              {[props.series[0]!.color ?? 'sage', 'amber'].map((color) => (
                <linearGradient key={color} id={`${id}${color}`} x2="0" y2="1" data-color={color}>
                  <stop offset="0" className={styles.barTop} />
                  <stop offset="1" className={styles.barFoot} />
                </linearGradient>
              ))}
            </defs>
          )}
          {columns(plot)}
        </svg>
      )}
      overlay={({ centres, band, y, point, visible }) => {
        const sums = props.labels.map((_, index) =>
          visible.reduce((sum, { values }) => sum + (values[index] ?? 0), 0),
        );
        const texts = sums.map(numbers.tooltip);
        if (!totals || Math.max(...texts.map((text) => text.length)) * charWidth + 6 > band)
          return null;
        return (
          <div
            className={styles.totals}
            aria-hidden="true"
            style={vars({ '--stagger': `${staggerFor(count)}ms` })}
          >
            {texts.map((text, index) => (
              <span
                key={index}
                data-on={(point.shown && point.column === index) || undefined}
                style={vars({
                  '--i': index,
                  '--x': `${centres[index]!}px`,
                  '--y': `${Math.round(y(sums[index]!))}px`,
                })}
              >
                {text}
              </span>
            ))}
          </div>
        );
      }}
    />
  );
}

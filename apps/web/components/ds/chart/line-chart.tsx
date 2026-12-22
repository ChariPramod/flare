'use client';

import { useId } from 'react';
import { Cartesian, type CartesianProps, type Plot } from './cartesian';
import { Curve, Fade } from './curve';
import { lineLength } from './motion';
import { vars } from './parts';
import styles from './chart.module.css';

export type LineChartProps = CartesianProps & { area?: boolean };

export function LineChart({ area = false, ...props }: LineChartProps) {
  const id = useId();
  const marks = ({ width, inset, height, y, band, centres, point, hidden, visible }: Plot) => {
    const x = centres[point.column] ?? 0;
    const reach = Math.max(band, 12);
    const chosen = point.row === null ? undefined : visible[point.row]?.key;
    const order = props.series.toReversed();
    return (
      <div className={styles.uncover} style={vars({ '--inset': `${inset}px` })}>
        <svg className={styles.curves} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none">
          {order.map(({ key, values, color = 'sage', dashed }) => (
            <g
              key={key}
              className={styles.series}
              data-color={color}
              data-dashed={dashed || undefined}
              data-hidden={hidden.includes(key) || undefined}
              data-chosen={chosen === key || undefined}
            >
              <g className={styles.dimmed}>
                <defs>
                  <Fade id={`${id}${key}-fade`} />
                </defs>
                <Curve
                  id={`${id}${key}`}
                  heights={values.map(y)}
                  base={height}
                  fill={area && key === props.series[0]!.key ? `url(#${id}${key}-fade)` : undefined}
                />
              </g>
            </g>
          ))}
        </svg>
        <svg
          className={`${styles.curves} ${styles.bright}`}
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          style={vars({
            '--from': `${Math.max(x - inset - reach, -20)}px`,
            '--to': `${Math.max(width - inset - x - reach, -20)}px`,
          })}
        >
          {order.map(
            ({ key, color = 'sage', dashed }) =>
              !hidden.includes(key) && (
                <g key={key} data-color={color} data-dashed={dashed || undefined}>
                  <use href={`#${id}${key}`} />
                </g>
              ),
          )}
        </svg>
      </div>
    );
  };
  return (
    <Cartesian
      {...props}
      kind={area ? 'area' : 'line'}
      layout="line"
      drawLength={lineLength}
      marks={marks}
      overlay={({ centres, y, point, visible }) => (
        <div
          className={styles.cursor}
          data-shown={point.shown || undefined}
          style={vars({ '--x': `${Math.round(centres[point.column] ?? 0)}px` })}
          aria-hidden="true"
        >
          <i className={styles.hairline} />
          {visible.map(
            ({ key, values, color = 'sage' }, index) =>
              (point.row === null || point.row === index) && (
                <i
                  key={key}
                  className={styles.dot}
                  data-color={color}
                  style={vars({ '--y': `${y(values[point.column] ?? 0).toFixed(1)}px` })}
                />
              ),
          )}
        </div>
      )}
    />
  );
}

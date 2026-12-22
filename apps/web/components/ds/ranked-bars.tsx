'use client';

import { counts, formatRate, type NumberStyle } from './chart/format';
import { barsLength, staggerFor, useDraw } from './chart/motion';
import { vars } from './chart/parts';
import { TextLink } from './text-link';
import styles from './ranked-bars.module.css';

export type RankedItem = { name: string; value: number; href?: string };

export function RankedBars({
  label,
  items,
  numbers = counts,
  className = '',
}: {
  label: string;
  items: RankedItem[];
  numbers?: NumberStyle;
  className?: string;
}) {
  const { ref, draw } = useDraw<HTMLOListElement>(barsLength(items.length));
  const ranked = items.toSorted((a, b) => b.value - a.value);
  const most = ranked[0]?.value || 1;
  const total = ranked.reduce((sum, { value }) => sum + value, 0) || 1;
  const chars = Math.max(1, ...ranked.map(({ value }) => numbers.full(value).length));
  return (
    <ol
      ref={ref}
      data-slot="ranked-bars"
      aria-label={label}
      className={`${styles.list} ${className}`}
      data-draw={draw}
      style={vars({ '--stagger': `${staggerFor(items.length)}ms`, '--chars': chars })}
    >
      {ranked.map(({ name, value, href }, index) => (
        <li key={name} style={vars({ '--i': index, '--left': `${(1 - value / most) * 100}%` })}>
          <span aria-hidden="true">{index + 1}</span>
          <strong title={name}>
            {href ? (
              <TextLink href={href} variant="inherit">
                {name}
              </TextLink>
            ) : (
              name
            )}
          </strong>
          <i aria-hidden="true">
            <u />
          </i>
          <em aria-hidden="true">{formatRate((value / total) * 100)}</em>
          <b>{numbers.full(value)}</b>
        </li>
      ))}
    </ol>
  );
}

'use client';

import { ArrowDown, ArrowUp } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Badge } from './badge';
import { Card } from './card';
import { FirstCount } from './chart/first-count';
import { changeFrom, formatFull } from './chart/format';
import { useDraw } from './chart/motion';
import { vars } from './chart/parts';
import { Sparkline } from './chart/sparkline';
import { durations, formatNumber } from './motion';
import styles from './stat-tile.module.css';

export type StatTileProps = {
  label: string;
  value: number;
  decimals?: number;
  unit?: string;
  change?: number;
  goodWhen?: 'up' | 'down';
  note?: string;
  values?: number[];
  titles?: string[];
  href?: string;
  className?: string;
};

export function ChangeChip({
  change,
  goodWhen = 'up',
  unit = '%',
  className = '',
}: {
  change: number;
  goodWhen?: 'up' | 'down';
  unit?: string;
  className?: string;
}) {
  const size = Math.abs(change);
  const flat = size < 0.05;
  const up = change > 0;
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <Badge
      tone={flat ? 'neutral' : up === (goodWhen === 'up') ? 'sage' : 'red'}
      icon={flat ? undefined : <Arrow />}
      className={className}
    >
      <span className="visually-hidden">{flat ? 'No change' : up ? 'Up' : 'Down'} </span>
      {formatNumber(size, size < 100 ? 1 : 0)}
      {unit}
    </Badge>
  );
}

export function StatTile({
  label,
  value,
  decimals = 0,
  unit,
  change,
  goodWhen = 'up',
  note,
  values = [],
  titles = [],
  href,
  className = '',
}: StatTileProps) {
  const id = useId();
  const [index, setIndex] = useState<number | null>(null);
  const { ref, draw } = useDraw<HTMLElement>(durations[6]);
  const shown = index === null ? value : (values[index] ?? 0);
  const shownChange = index === null ? change : changeFrom(shown, values[index - 1]);
  const bad =
    change !== undefined && Math.abs(change) >= 0.05 && change > 0 !== (goodWhen === 'up');
  const text = (number: number) =>
    `${decimals ? formatNumber(number, decimals) : formatFull(number)}${unit ?? ''}`;
  return (
    <Card
      ref={ref}
      data-draw={draw}
      data-opens={href !== undefined || undefined}
      role="group"
      aria-labelledby={id}
      className={`${styles.tile} ${className}`}
      style={vars({ '--card-padding': '0px' })}
    >
      <div className={styles.top}>
        <h3 id={id}>{href === undefined ? label : <Link href={href}>{label}</Link>}</h3>
        {change !== undefined && (
          <span className={styles.change} data-none={shownChange === null || undefined}>
            <ChangeChip change={shownChange ?? 0} goodWhen={goodWhen} />
          </span>
        )}
      </div>
      <FirstCount
        draw={draw}
        value={shown}
        decimals={decimals}
        unit={unit}
        className={styles.value}
        unitClassName={styles.unit}
      />
      <p className={styles.note}>{index === null ? note : titles[index]}</p>
      {values.length > 1 && (
        <Sparkline
          className={styles.spark}
          values={values}
          height={56}
          color={bad ? 'red' : 'sage'}
          label={`${label}, day by day`}
          describe={(at) => `${titles[at] ?? ''}. ${text(values[at] ?? 0)}`}
          onPoint={setIndex}
        />
      )}
    </Card>
  );
}

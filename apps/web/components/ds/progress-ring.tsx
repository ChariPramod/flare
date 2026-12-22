'use client';

import { Check, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Card, type CardProps } from './card';
import { AnimatedNumber } from './motion';
import styles from './progress-ring.module.css';

export type ProgressRingProps = Omit<ComponentProps<'span'>, 'children'> & {
  value: number;
  label: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  caption?: ReactNode;
  tone?: 'sage' | 'amber' | 'red' | 'ink';
  instant?: boolean;
};

const shapes = {
  sm: { box: 18, stroke: 2, check: 0 },
  md: { box: 36, stroke: 3, check: 16 },
  lg: { box: 64, stroke: 4, check: 24 },
  xl: { box: 112, stroke: 6, check: 32 },
} as const;

export function ProgressRing({
  value,
  label,
  size = 'md',
  tone = 'sage',
  caption,
  instant = false,
  className = '',
  ...rest
}: ProgressRingProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(instant);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setSeen(true);
      observer.disconnect();
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const { box, stroke, check } = shapes[size];
  const amount = Math.min(100, Math.max(0, value));
  const circle = { cx: box / 2, cy: box / 2, r: (box - stroke) / 2, strokeWidth: stroke };
  return (
    <span
      {...rest}
      ref={ref}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(amount)}
      data-slot="progress-ring"
      data-size={size}
      data-tone={tone}
      className={`${styles.ring} ${className}`}
    >
      <svg viewBox={`0 0 ${box} ${box}`} width={box} height={box} aria-hidden="true">
        <circle {...circle} className={styles.track} />
        <circle
          {...circle}
          pathLength={100}
          className={styles.value}
          data-empty={amount === 0 || undefined}
          strokeDasharray="100 200"
          strokeDashoffset={seen ? 100 - amount : 100}
        />
      </svg>
      {size !== 'sm' && (
        <span aria-hidden="true" data-slot="progress-ring-value" className={styles.number}>
          {amount === 100 ? (
            <Check size={check} strokeWidth={2} className={styles.check} />
          ) : seen ? (
            <AnimatedNumber value={Math.round(amount)} unit="%" />
          ) : (
            '0%'
          )}
          {size === 'xl' && caption && <span className={styles.caption}>{caption}</span>}
        </span>
      )}
    </span>
  );
}

export type RingProgressCardProps = Omit<CardProps, 'title' | 'children' | 'tone' | 'selected'> & {
  value: number;
  title: string;
  detail: ReactNode;
  tone?: ProgressRingProps['tone'];
};

export function RingProgressCard({
  value,
  title,
  detail,
  tone,
  className = '',
  ...rest
}: RingProgressCardProps) {
  return (
    <Card {...rest} className={`${styles.card} ${className}`}>
      <ProgressRing value={value} label={title} tone={tone} />
      <span className={styles.text}>
        <span data-slot="ring-card-title" className={styles.title}>
          {title}
        </span>
        <span data-slot="ring-card-detail" className={styles.detail}>
          {detail}
        </span>
      </span>
      {rest.href !== undefined && (
        <ChevronRight size={16} strokeWidth={1.6} aria-hidden="true" className={styles.chevron} />
      )}
    </Card>
  );
}

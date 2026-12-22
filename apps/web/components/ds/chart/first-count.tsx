'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { AnimatedNumber, formatNumber } from '../motion';
import type { Draw } from './motion';
import styles from './chart.module.css';

const never = () => () => undefined;
function useHydrated() {
  return useState(
    useSyncExternalStore(
      never,
      () => false,
      () => true,
    ),
  )[0];
}

export function FirstCount({
  draw,
  value,
  decimals = 0,
  unit,
  className = '',
  unitClassName,
}: {
  draw: Draw;
  value: number;
  decimals?: number;
  unit?: ReactNode;
  className?: string;
  unitClassName?: string;
}) {
  const hydrated = useHydrated();
  const ready = hydrated || draw !== 'waiting';
  const ref = useRef<HTMLSpanElement>(null);
  const ghost = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const widest = ref.current!.querySelector<HTMLElement>('[data-widest]');
    const spare = widest ? widest.offsetWidth - ghost.current!.offsetWidth : 0;
    ref.current!.style.setProperty('--spare', `${-Math.max(0, spare)}px`);
  });
  return (
    <span ref={ref} className={`${styles.count} ${className}`} data-ready={ready || undefined}>
      <AnimatedNumber
        key={ready ? 'ready' : 'waiting'}
        value={value}
        decimals={decimals}
        unit={unit}
        unitClassName={unitClassName}
      />
      <span ref={ghost} className={styles.ghost} aria-hidden="true">
        {formatNumber(value, decimals)}
      </span>
    </span>
  );
}

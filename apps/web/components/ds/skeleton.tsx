'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import { useDelayed } from './delayed';
import styles from './skeleton.module.css';

export type SkeletonProps = Omit<ComponentProps<'span'>, 'children'> & {
  shape?: 'block' | 'text' | 'circle' | 'pill';
  width?: number | string;
  height?: number;
};

export function Skeleton({
  shape = 'block',
  width,
  height,
  className = '',
  style,
  ...rest
}: SkeletonProps) {
  return (
    <span
      {...rest}
      aria-hidden="true"
      data-slot="skeleton"
      data-shape={shape}
      className={`${styles.block} ${className}`}
      style={{ width, height, ...style }}
    />
  );
}

export function SkeletonText({ lines = 1, last = '62%' }: { lines?: number; last?: string }) {
  return (
    <span className={styles.lines} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} className={styles.line}>
          <Skeleton shape="text" width={lines > 1 && index === lines - 1 ? last : '100%'} />
        </span>
      ))}
    </span>
  );
}

export function SkeletonTile() {
  return (
    <div className={styles.tile} aria-hidden="true" data-slot="skeleton-tile">
      <span className={styles.line}>
        <Skeleton shape="text" width="44%" />
      </span>
      <span className={styles.stat}>
        <Skeleton width="58%" height={24} />
      </span>
      <span className={styles.line}>
        <Skeleton shape="text" width="72%" />
      </span>
    </div>
  );
}

export function SkeletonRow({ columns = 3 }: { columns?: number }) {
  return (
    <div className={styles.row} aria-hidden="true" data-slot="skeleton-row">
      <span className={styles.first}>
        <Skeleton shape="circle" width={24} height={24} />
        <Skeleton shape="text" width="56%" />
      </span>
      {Array.from({ length: Math.max(columns - 1, 0) }, (_, index) => (
        <Skeleton key={index} shape="text" width={index % 2 ? 44 : 64} />
      ))}
    </div>
  );
}

export function SkeletonCard({ lines = 2 }: { lines?: number }) {
  return (
    <div className={styles.card} aria-hidden="true" data-slot="skeleton-card">
      <div className={styles.cardHeading}>
        <Skeleton shape="circle" width={32} height={32} />
        <span className={styles.lines}>
          <span className={styles.line}>
            <Skeleton shape="text" width="48%" />
          </span>
          <span className={styles.line}>
            <Skeleton shape="text" width="30%" />
          </span>
        </span>
      </div>
      <SkeletonText lines={lines} />
      <Skeleton shape="pill" width={96} height={32} />
    </div>
  );
}

export type SkeletonSwapProps = Omit<ComponentProps<'div'>, 'children'> & {
  loading: boolean;
  skeleton: ReactNode;
  label?: string;
  children: ReactNode;
};

export function SkeletonSwap({
  loading,
  skeleton,
  label = 'Loading',
  className = '',
  children,
  ...rest
}: SkeletonSwapProps) {
  const visible = useDelayed(loading);
  const [seen, setSeen] = useState({ visible, leaving: false });
  const [loaded, setLoaded] = useState(!loading);
  if (seen.visible !== visible) setSeen({ visible, leaving: seen.visible });
  if (!loading && !loaded) setLoaded(true);
  return (
    <div
      {...rest}
      data-slot="skeleton-swap"
      data-state={visible ? 'loading' : loading ? 'waiting' : 'ready'}
      aria-busy={loading || visible || undefined}
      className={`${styles.swap} ${className}`}
    >
      {loaded && (
        <div
          data-slot="skeleton-content"
          data-shown={!visible || undefined}
          inert={visible}
          className={styles.layer}
        >
          {children}
        </div>
      )}
      {(loading || visible || seen.leaving) && (
        <div
          data-slot="skeleton-shape"
          data-shown={visible || undefined}
          aria-hidden="true"
          className={styles.layer}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && !visible) {
              setSeen({ visible, leaving: false });
            }
          }}
        >
          {skeleton}
        </div>
      )}
      <span role="status" className="visually-hidden">
        {visible ? label : ''}
      </span>
    </div>
  );
}

'use client';

import { X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import styles from './filter-chip.module.css';
import { formatNumber } from './motion';
import { useChosen } from './use-chosen';

export function FilterChip({
  selected,
  defaultSelected = false,
  onSelectedChange,
  icon,
  count,
  onClick,
  className = '',
  children,
  ...rest
}: ComponentProps<'button'> & {
  selected?: boolean;
  defaultSelected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  icon?: ReactNode;
  count?: number;
}) {
  const [chosen, choose] = useChosen(selected, defaultSelected, onSelectedChange);
  return (
    <button
      type="button"
      data-slot="filter-chip"
      data-state={chosen ? 'on' : 'off'}
      aria-pressed={chosen}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) choose(!chosen);
      }}
      className={`pressable ${styles.chip} ${className}`}
    >
      {icon && <span className={styles.icon}>{icon}</span>}
      <span className={styles.words}>
        {children}
        {count !== undefined && <span className={styles.count}>{formatNumber(count)}</span>}
      </span>
    </button>
  );
}

export function AppliedFilter({
  name,
  onRemove,
  className = '',
  children,
  ...rest
}: ComponentProps<'span'> & { name: string; onRemove: () => void }) {
  return (
    <span
      data-slot="applied-filter"
      {...rest}
      className={`${styles.chip} ${styles.applied} ${className}`}
    >
      <span className={styles.words}>
        <span className={styles.name}>{name}</span>
        {children}
      </span>
      <button
        type="button"
        aria-label={`Remove the ${name} filter`}
        className={`pressable ${styles.remove}`}
        onClick={onRemove}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </span>
  );
}

export function FilterChips({
  label,
  className = '',
  ...rest
}: ComponentProps<'div'> & { label: string }) {
  return (
    <div
      role="group"
      data-slot="filter-chips"
      aria-label={label}
      {...rest}
      className={`${styles.chips} ${className}`}
    />
  );
}

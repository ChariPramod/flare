'use client';

import { ChevronsUpDown } from 'lucide-react';
import styles from './environment-chip.module.css';
import { StatusDot } from './status-dot';

export type EnvironmentOption = { id: string; name: string };

export function shortEnvironment(name: string) {
  if (/^prod/i.test(name)) return 'Prod';
  if (/^dev/i.test(name)) return 'Dev';
  return /^stag/i.test(name) ? 'Stage' : name;
}

export function EnvironmentChip({
  options,
  value,
  production,
  size = 'full',
  still = false,
  disabled,
  onValueChange,
  className = '',
}: {
  options: EnvironmentOption[];
  value?: string;
  production: boolean;
  size?: 'full' | 'short' | 'dot';
  still?: boolean;
  disabled?: boolean;
  onValueChange: (id: string) => void;
  className?: string;
}) {
  const name = options.find((option) => option.id === value)?.name ?? 'Unavailable';
  return (
    <span
      data-slot="environment-chip"
      data-size={size}
      title={name}
      className={`${styles.chip} ${className}`}
    >
      <StatusDot tone={production ? 'sage' : 'amber'} />
      {size !== 'dot' && (
        <span aria-hidden="true" className={styles.name}>
          {size === 'short' ? shortEnvironment(name) : name}
        </span>
      )}
      {size !== 'short' && <ChevronsUpDown size={12} strokeWidth={1.8} aria-hidden="true" />}
      {!still && (
        <select
          aria-label="Environment"
          disabled={disabled}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          className={styles.select}
        >
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}

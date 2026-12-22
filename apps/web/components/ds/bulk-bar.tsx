'use client';

import { X } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import styles from './bulk-bar.module.css';
import { Button, IconButton } from './button';
import { AnimatedNumber } from './motion';

export function BulkBar({
  count,
  onClear,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { count: number; onClear: () => void }) {
  const [shown, setShown] = useState(count);
  if (count && count !== shown) setShown(count);
  return (
    <div
      role="group"
      aria-label="Selected rows"
      {...rest}
      inert={!count}
      data-slot="bulk-bar"
      data-state={count ? 'open' : 'closed'}
      data-reduced="fade"
      className={`${styles.bar} ${className}`}
    >
      <span data-slot="bulk-count" className={styles.count}>
        <AnimatedNumber value={shown} motion="change" /> selected
      </span>
      <span className={styles.actions}>{children}</span>
      <IconButton label="Clear the selection" size="xs" className={styles.close} onClick={onClear}>
        <X size={16} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export function BulkAction({
  icon,
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'leading'> & { icon: ReactNode }) {
  return (
    <Button
      {...rest}
      variant="ghost"
      size="xs"
      leading={icon}
      className={`${styles.action} ${className}`}
    />
  );
}

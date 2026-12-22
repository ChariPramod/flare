'use client';

import type { LucideIcon } from 'lucide-react';
import { useState, type PointerEvent } from 'react';
import styles from './nav-icon.module.css';

export function useActOnce() {
  const [acting, setActing] = useState(false);
  return {
    acting,
    act: (event: PointerEvent) => {
      if (event.pointerType !== 'touch') setActing(true);
    },
    rest: () => setActing(false),
  };
}

export function NavIcon({
  icon: Icon,
  size = 16,
  acting = false,
  onActed,
}: {
  icon: LucideIcon;
  size?: number;
  acting?: boolean;
  onActed?: () => void;
}) {
  return (
    <span
      data-slot="nav-icon"
      data-acting={acting || undefined}
      aria-hidden="true"
      className={styles.icon}
      onAnimationEnd={onActed}
    >
      <Icon size={size} strokeWidth={1.6} />
    </span>
  );
}

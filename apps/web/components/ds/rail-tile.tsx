'use client';

import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { SlidingHighlight } from './motion';
import { NavIcon, useActOnce } from './nav-icon';
import { tipWhen } from './nav-row';
import styles from './rail-tile.module.css';
import { Tooltip } from './tooltip';

export type RailTileProps = Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & {
  icon: LucideIcon;
  label: string;
  open?: boolean;
  hint?: boolean;
  highlight: string;
};

export function RailTile({
  icon,
  label,
  open = false,
  hint = true,
  highlight,
  className = '',
  ...rest
}: RailTileProps) {
  const { acting, act, rest: settle } = useActOnce();
  return (
    <div data-slot="rail-slot" className={styles.slot}>
      {open && <SlidingHighlight group={highlight} className={styles.marker} />}
      <Tooltip label={label} side="right">
        <button
          type="button"
          {...tipWhen(hint)}
          {...rest}
          data-slot="rail-tile"
          aria-label={label}
          aria-pressed={open}
          className={`${styles.tile} ${className}`}
          onPointerEnter={act}
        >
          <NavIcon icon={icon} size={18} acting={acting} onActed={settle} />
        </button>
      </Tooltip>
    </div>
  );
}

'use client';

import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';
import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { Count } from './count';
import { SlidingHighlight } from './motion';
import { NavIcon, useActOnce } from './nav-icon';
import styles from './nav-row.module.css';
import { StatusDot, type DotTone } from './status-dot';
import { Tooltip } from './tooltip';

export type NavCount = {
  value?: number;
  more?: boolean;
  label: string;
  variant?: 'plain' | 'soft' | 'attention';
  dot?: DotTone;
};

const stay = (event: SyntheticEvent) => event.preventDefault();
export const tipWhen = (shown: boolean) =>
  shown ? undefined : { onPointerMove: stay, onFocus: stay };

export type NavRowProps = Omit<ComponentProps<typeof Link>, 'children'> & {
  icon: LucideIcon;
  label: string;
  count?: NavCount;
  current?: boolean;
  collapsed?: boolean;
  highlight: string;
};

export function NavRow({
  icon,
  label,
  count,
  current = false,
  collapsed = false,
  highlight,
  className = '',
  ...rest
}: NavRowProps) {
  const row = useRef<HTMLAnchorElement>(null);
  const description = useId();
  const { acting, act, rest: settle } = useActOnce();
  const mark = count?.dot === 'sage' ? undefined : (count?.dot ?? (count?.variant && 'ink'));
  useLayoutEffect(() => {
    if (!current || document.documentElement.dataset.input !== 'keyboard') return;
    for (const slide of row.current!.firstElementChild?.getAnimations() ?? []) slide.finish();
  }, [current]);
  return (
    <Tooltip label={label} side="right">
      <Link
        {...tipWhen(collapsed)}
        {...rest}
        ref={row}
        data-slot="nav-row"
        data-collapsed={collapsed || undefined}
        aria-label={label}
        aria-current={current ? 'page' : undefined}
        aria-describedby={count ? description : undefined}
        className={`${styles.row} ${className}`}
        onPointerEnter={act}
      >
        {current && <SlidingHighlight group={highlight} className={styles.fill} />}
        <span className={styles.icon} data-mark={mark && collapsed ? mark : undefined}>
          <NavIcon icon={icon} acting={acting} onActed={settle} />
          {mark && <i className={styles.mark} data-tone={mark} aria-hidden="true" />}
        </span>
        <span data-fades className={styles.label}>
          {label}
        </span>
        {count && (
          <span data-fades className={styles.end}>
            {count.dot && <StatusDot tone={count.dot} />}
            {count.value !== undefined && (
              <span aria-hidden="true" className={styles.number}>
                <Count value={count.value} variant={count.variant} />
                {count.more && <span className={styles.more}>+</span>}
              </span>
            )}
            <span id={description} className="visually-hidden">
              {count.label}
            </span>
          </span>
        )}
      </Link>
    </Tooltip>
  );
}

export function NavLabel({
  id,
  note,
  action,
  children,
}: {
  id?: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-slot="nav-label" className={styles.heading}>
      <span id={id} data-fades className={styles.name}>
        {children}
      </span>
      {note !== undefined && note !== null && note !== false && (
        <span data-fades className={styles.note}>
          {note}
        </span>
      )}
      {action}
    </div>
  );
}

export function NavGroup({ name, children }: { name?: string; children: ReactNode }) {
  const label = useId();
  return (
    <div
      data-slot="nav-group"
      role={name ? 'group' : undefined}
      aria-labelledby={name ? label : undefined}
      className={styles.group}
    >
      {name && <NavLabel id={label}>{name}</NavLabel>}
      {children}
    </div>
  );
}

export function NavChildren({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul data-slot="nav-children" aria-label={label} className={styles.children}>
      {children}
    </ul>
  );
}

export function NavChild({
  current = false,
  count,
  children,
  ...rest
}: ComponentProps<'a'> & { current?: boolean; count?: number }) {
  return (
    <li>
      <a
        {...rest}
        data-slot="nav-child"
        aria-current={current ? 'true' : undefined}
        className={styles.child}
      >
        <span className={styles.label}>{children}</span>
        {count !== undefined && <Count value={count} />}
      </a>
    </li>
  );
}

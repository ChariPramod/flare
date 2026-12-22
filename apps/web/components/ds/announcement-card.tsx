'use client';

import { X } from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import styles from './announcement-card.module.css';
import { Button, IconButton } from './button';
import { sparkDots } from './spark-dots';

const pitch = 8;
const dots = sparkDots(47, pitch);

function DotField({ at }: { at: string }) {
  const id = useId();
  return (
    <svg data-slot="dot-field" aria-hidden="true" className={styles.field}>
      <defs>
        <pattern
          id={id}
          x={-pitch / 2}
          y={-pitch / 2}
          width={pitch}
          height={pitch}
          patternUnits="userSpaceOnUse"
        >
          <circle cx={pitch / 2} cy={pitch / 2} r={1} />
        </pattern>
      </defs>
      <svg x={at} y="50%" overflow="visible">
        <rect x={-800} y={-200} width={1600} height={400} fill={`url(#${id})`} />
        <g className={styles.spark}>
          {dots.map(({ x, y }) => (
            <circle key={`${x} ${y}`} cx={x} cy={y} r={1} />
          ))}
        </g>
      </svg>
    </svg>
  );
}

export type AnnouncementCardProps = Omit<ComponentProps<'section'>, 'children'> & {
  chip: ReactNode;
  children: ReactNode;
  action: ReactNode;
  actionHref?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  glow?: 'sage' | 'amber';
  compact?: boolean;
};

export function AnnouncementCard({
  chip,
  children,
  action,
  actionHref,
  onAction,
  onDismiss,
  glow = 'sage',
  compact = false,
  className = '',
  ...rest
}: AnnouncementCardProps) {
  const [closing, setClosing] = useState(false);
  const chipId = useId();
  const close = () => setClosing(true);
  const picture = (
    <div data-slot="announcement-picture" className={styles.picture}>
      <span aria-hidden="true" className={styles.glow} data-glow={glow} />
      <DotField at={compact ? '84%' : '50%'} />
    </div>
  );
  return (
    <section
      aria-labelledby={chipId}
      {...rest}
      inert={closing}
      data-slot="announcement-card"
      data-state={closing ? 'closing' : 'open'}
      data-compact={compact || undefined}
      className={`${styles.root} ${className}`}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === 'opacity') onDismiss?.();
      }}
    >
      <div className={styles.row}>
        <div className={styles.card}>
          {picture}
          <span id={chipId} data-slot="announcement-chip" className={styles.chip}>
            {chip}
          </span>
          {onDismiss && (
            <IconButton
              label="Close"
              variant="outline"
              size="xs"
              className={styles.close}
              onClick={close}
            >
              <X size={14} strokeWidth={1.8} aria-hidden="true" />
            </IconButton>
          )}
          <div className={styles.content}>
            <p data-slot="announcement-text">{children}</p>
            <div data-slot="announcement-actions" className={styles.actions}>
              <Button
                variant="primary"
                size={compact ? 'xs' : 'sm'}
                href={actionHref}
                onClick={onAction}
              >
                {action}
              </Button>
              {onDismiss && (
                <Button variant="ghost" size={compact ? 'xs' : 'sm'} onClick={close}>
                  Later
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

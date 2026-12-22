'use client';

import { Bell, CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import type { Tone } from './badge';
import { IconButton } from './button';
import styles from './banner.module.css';

const icons = {
  neutral: Bell,
  sage: CircleCheck,
  amber: TriangleAlert,
  red: CircleAlert,
  blue: Info,
};

export type BannerProps = Omit<ComponentProps<'div'>, 'title'> & {
  tone?: Tone;
  title?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  layout?: 'card' | 'page';
  onDismiss?: () => void;
};

function gapAround(element: HTMLElement) {
  const parent = element.parentElement;
  if (!parent || parent.childElementCount < 2) return 0;
  const { display, flexDirection, rowGap } = getComputedStyle(parent);
  const stacked = display.includes('flex') && flexDirection.startsWith('column');
  return stacked ? Number.parseFloat(rowGap) || 0 : 0;
}

export function Banner({
  tone = 'neutral',
  title,
  icon,
  action,
  layout = 'card',
  onDismiss,
  className = '',
  children,
  ...rest
}: BannerProps) {
  const root = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'open' | 'closing' | 'closed'>('open');
  const [gap, setGap] = useState(0);
  if (state === 'closed') return null;
  const Icon = icons[tone];
  return (
    <div
      ref={root}
      data-slot="banner"
      data-state={state}
      className={styles.root}
      style={{ '--gap-around': `${gap}px` } as CSSProperties}
      inert={state === 'closing'}
      onTransitionEnd={(event) => {
        if (event.target !== root.current || event.propertyName !== 'opacity') return;
        setState('closed');
        onDismiss?.();
      }}
    >
      <div className={styles.clip}>
        <div
          {...rest}
          role={tone === 'red' ? 'alert' : 'status'}
          data-slot="banner-body"
          data-tone={tone}
          data-layout={layout}
          data-titled={title ? '' : undefined}
          className={`${styles.banner} ${className}`}
        >
          <span data-slot="banner-icon" className={styles.icon} aria-hidden="true">
            {icon ?? <Icon size={18} />}
          </span>
          <div className={styles.text}>
            {title && (
              <p data-slot="banner-title" className={styles.title}>
                {title}
              </p>
            )}
            {children && <div data-slot="banner-message">{children}</div>}
          </div>
          {action && (
            <div data-slot="banner-action" className={styles.action}>
              {action}
            </div>
          )}
          {onDismiss && (
            <IconButton
              label="Dismiss"
              size="xs"
              className={styles.close}
              onClick={() => {
                setGap(gapAround(root.current!));
                setState('closing');
              }}
            >
              <X size={16} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}

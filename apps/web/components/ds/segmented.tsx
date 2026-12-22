'use client';

import * as Primitive from '@radix-ui/react-radio-group';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { SlidingHighlight, formatNumber } from './motion';
import styles from './segmented.module.css';
import { useChosen } from './use-chosen';

const Context = createContext({ chosen: '', group: '', copy: false });

function clipToPill(copy: HTMLElement) {
  const item = copy.parentElement!.querySelector<HTMLElement>(':scope > [data-state="checked"]');
  const pill = item?.firstElementChild;
  const slide = pill?.getAnimations()[0];
  if (!item || !pill || !slide?.effect) return;
  const { duration, easing } = slide.effect.getTiming();
  const frame = copy.getBoundingClientRect();
  const radius = getComputedStyle(item).borderTopLeftRadius;
  const clip = (box: DOMRect) =>
    `inset(${box.top - frame.top}px ${frame.right - box.right}px ${frame.bottom - box.bottom}px ${box.left - frame.left}px round ${radius})`;
  const settle = () => delete copy.dataset.moving;
  copy.dataset.moving = 'true';
  const follow = copy.animate(
    { clipPath: [clip(pill.getBoundingClientRect()), clip(item.getBoundingClientRect())] },
    { duration, easing },
  );
  follow.onfinish = settle;
  return () => {
    follow.cancel();
    settle();
  };
}

export function Segmented({
  label,
  value,
  defaultValue = '',
  onValueChange,
  size = 'md',
  block = false,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'asChild' | 'value' | 'defaultValue'> & {
  label: string;
  value?: string;
  defaultValue?: string;
  size?: 'sm' | 'md';
  block?: boolean;
}) {
  const [chosen, choose] = useChosen(value, defaultValue, onValueChange);
  const group = useId();
  const copy = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => clipToPill(copy.current!), [chosen]);
  return (
    <Primitive.Root
      data-slot="segmented"
      data-size={size}
      data-block={block || undefined}
      aria-label={label}
      orientation="horizontal"
      {...rest}
      value={chosen}
      onValueChange={choose}
      className={`${styles.track} ${className}`}
    >
      <Context value={{ chosen, group, copy: false }}>{children}</Context>
      <span ref={copy} aria-hidden="true" data-slot="segmented-copy" className={styles.copy}>
        <Context value={{ chosen, group, copy: true }}>{children}</Context>
      </span>
    </Primitive.Root>
  );
}

export function Segment({
  value,
  icon,
  count,
  label,
  disabled,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Item>, 'asChild'> & {
  icon?: ReactNode;
  count?: number;
  label?: string;
}) {
  const { chosen, group, copy } = useContext(Context);
  const content = (
    <>
      {icon && <span className={styles.icon}>{icon}</span>}
      {children !== undefined && (
        <span className={styles.words}>
          <span className={styles.text}>{children}</span>
          {count !== undefined && <span className={styles.count}>{formatNumber(count)}</span>}
        </span>
      )}
    </>
  );
  const shared = {
    'data-icon-only': children === undefined || undefined,
    className: `${styles.segment} ${className}`,
  };
  if (copy)
    return (
      <span
        {...shared}
        data-chosen={value === chosen || undefined}
        data-disabled={disabled || undefined}
      >
        {content}
      </span>
    );
  return (
    <Primitive.Item
      data-slot="segment"
      aria-label={label}
      title={children === undefined ? label : undefined}
      disabled={disabled}
      {...rest}
      {...shared}
      value={value}
    >
      {value === chosen && <SlidingHighlight group={group} className={styles.pill} />}
      {content}
    </Primitive.Item>
  );
}

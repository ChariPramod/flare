'use client';

import * as Primitive from '@radix-ui/react-tabs';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { SlidingHighlight, formatNumber } from './motion';
import styles from './tabs.module.css';
import { useChosen } from './use-chosen';

const Context = createContext({ chosen: '', group: '', choose: (_value: string) => {} });

export function Tabs({
  value,
  defaultValue = '',
  onValueChange,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'asChild'>) {
  const [chosen, choose] = useChosen(value, defaultValue, onValueChange);
  const group = useId();
  return (
    <Primitive.Root
      data-slot="tabs"
      {...rest}
      value={chosen}
      onValueChange={choose}
      className={`${styles.root} ${className}`}
    >
      <Context value={{ chosen, group, choose }}>{children}</Context>
    </Primitive.Root>
  );
}

export function TabsList({
  label,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.List>, 'asChild' | 'ref'> & { label: string }) {
  const { chosen } = useContext(Context);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = list.current!;
    const tab = element.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab || element.scrollWidth <= element.clientWidth) return;
    const edge = element.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    const margin = 32;
    const before = Math.min(0, box.left - edge.left - margin);
    const after = Math.max(0, box.right - edge.right + margin);
    element.scrollBy({ left: before || after, behavior: 'smooth' });
  }, [chosen]);
  return (
    <Primitive.List
      data-slot="tabs-list"
      aria-label={label}
      {...rest}
      ref={list}
      className={`${styles.list} ${className}`}
    >
      {children}
    </Primitive.List>
  );
}

function TabButton({ onMouseDown, ...rest }: ComponentProps<'button'>) {
  return (
    <button
      {...rest}
      onMouseDown={(event) => {
        if (event.button !== 0 || event.ctrlKey) onMouseDown?.(event);
      }}
    />
  );
}

export function Tab({
  value,
  icon,
  count,
  onClick,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Trigger>, 'asChild'> & {
  icon?: ReactNode;
  count?: number;
}) {
  const { chosen, group, choose } = useContext(Context);
  return (
    <Primitive.Trigger
      data-slot="tab"
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && value !== chosen) choose(value);
      }}
      value={value}
      asChild
    >
      <TabButton className={`${styles.tab} ${className}`}>
        {value === chosen && <SlidingHighlight group={group} className={styles.underline} />}
        <span className={styles.label}>
          {icon && <span className={styles.icon}>{icon}</span>}
          <span className={styles.words}>
            {children}
            {count !== undefined && <span className={styles.count}>{formatNumber(count)}</span>}
          </span>
        </span>
      </TabButton>
    </Primitive.Trigger>
  );
}

export function TabPanel({
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Content>, 'asChild'>) {
  return (
    <Primitive.Content
      data-slot="tab-panel"
      data-reduced="fade"
      {...rest}
      className={`${styles.panel} ${className}`}
    />
  );
}

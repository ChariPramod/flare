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

export type TabsVariant = 'line' | 'pill';

const Context = createContext({
  chosen: '',
  group: '',
  variant: 'line' as TabsVariant,
  choose: (_value: string) => {},
});

export function Tabs({
  value,
  defaultValue = '',
  onValueChange,
  variant = 'line',
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Root>, 'asChild'> & { variant?: TabsVariant }) {
  const [chosen, choose] = useChosen(value, defaultValue, onValueChange);
  const group = useId();
  return (
    <Primitive.Root
      data-slot="tabs"
      data-variant={variant}
      {...rest}
      value={chosen}
      onValueChange={choose}
      className={`${styles.root} ${className}`}
    >
      <Context value={{ chosen, group, variant, choose }}>{children}</Context>
    </Primitive.Root>
  );
}

export function TabsList({
  label,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.List>, 'asChild' | 'ref'> & { label: string }) {
  const { chosen, variant } = useContext(Context);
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
      data-variant={variant}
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
  const { chosen, group, variant, choose } = useContext(Context);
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
      <TabButton data-variant={variant} className={`${styles.tab} ${className}`}>
        {value === chosen && <SlidingHighlight group={group} className={styles[variant]} />}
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

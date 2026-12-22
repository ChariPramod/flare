'use client';

import { X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import styles from './filter-chip.module.css';
import { Menu, MenuContent, MenuTrigger } from './menu';
import { formatNumber } from './motion';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { useChosen } from './use-chosen';

export function FilterChip({
  selected,
  defaultSelected = false,
  onSelectedChange,
  icon,
  count,
  onClick,
  className = '',
  children,
  ...rest
}: ComponentProps<'button'> & {
  selected?: boolean;
  defaultSelected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  icon?: ReactNode;
  count?: number;
}) {
  const [chosen, choose] = useChosen(selected, defaultSelected, onSelectedChange);
  return (
    <button
      type="button"
      data-slot="filter-chip"
      data-state={chosen ? 'on' : 'off'}
      aria-pressed={chosen}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) choose(!chosen);
      }}
      className={`pressable ${styles.chip} ${className}`}
    >
      {icon && <span className={styles.icon}>{icon}</span>}
      <span className={styles.words}>
        {children}
        {count !== undefined && <span className={styles.count}>{formatNumber(count)}</span>}
      </span>
    </button>
  );
}

type PartEditor = {
  label: string;
  menu?: ReactNode;
  form?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

function Part({
  name,
  editor,
  children,
}: {
  name: 'field' | 'operator' | 'value';
  editor?: PartEditor;
  children: ReactNode;
}) {
  if (!editor) {
    return (
      <span data-slot={`filter-${name}`} data-part={name} className={styles.part}>
        {children}
      </span>
    );
  }
  const { label, menu, form, open, onOpenChange, onCloseAutoFocus } = editor;
  const button = (
    <button
      type="button"
      data-slot={`filter-${name}`}
      data-part={name}
      aria-label={label}
      className={styles.part}
    >
      {children}
    </button>
  );
  if (form) {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>{button}</PopoverTrigger>
        <PopoverContent aria-label={label} className={styles.form}>
          {form}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>{button}</MenuTrigger>
      <MenuContent className={styles.menu} onCloseAutoFocus={onCloseAutoFocus}>
        {menu}
      </MenuContent>
    </Menu>
  );
}

export function AppliedFilter({
  name,
  icon,
  operator,
  editors = {},
  arrived = false,
  onRemove,
  className = '',
  children,
  ...rest
}: ComponentProps<'span'> & {
  name: string;
  icon?: ReactNode;
  operator?: ReactNode;
  editors?: Partial<Record<'field' | 'operator' | 'value', PartEditor>>;
  arrived?: boolean;
  onRemove: () => void;
}) {
  return (
    <span
      role="group"
      aria-label={`${name} filter`}
      data-slot="applied-filter"
      data-arrived={arrived || undefined}
      data-reduced="fade"
      {...rest}
      className={`${styles.applied} ${className}`}
    >
      <Part name="field" editor={editors.field}>
        {icon && <span className={styles.icon}>{icon}</span>}
        {name}
      </Part>
      {operator && (
        <Part name="operator" editor={editors.operator}>
          {operator}
        </Part>
      )}
      <Part name="value" editor={editors.value}>
        <span className={styles.cut}>{children}</span>
      </Part>
      <button
        type="button"
        data-slot="filter-remove"
        aria-label={`Remove the ${name} filter`}
        className={`${styles.part} ${styles.remove}`}
        onClick={onRemove}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </span>
  );
}

export function FilterChips({
  label,
  className = '',
  ...rest
}: ComponentProps<'div'> & { label: string }) {
  return (
    <div
      role="group"
      data-slot="filter-chips"
      aria-label={label}
      {...rest}
      className={`${styles.chips} ${className}`}
    />
  );
}

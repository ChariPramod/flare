'use client';

import { SlidersHorizontal } from 'lucide-react';
import { useRef, type ComponentProps, type ReactNode } from 'react';
import { Button } from './button';
import type { TableDensity } from './data-table';
import { Kbd } from './kbd';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from './menu';
import { usePageKey } from './page-keys';
import { SearchField } from './search-field';
import styles from './table-toolbar.module.css';

export function TableToolbar({
  search,
  view,
  action,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { search?: ReactNode; view?: ReactNode; action?: ReactNode }) {
  return (
    <div {...rest} data-slot="table-toolbar" className={`${styles.root} ${className}`}>
      {search && <div className={styles.search}>{search}</div>}
      {children && <div className={styles.filters}>{children}</div>}
      {(view || action) && (
        <div className={styles.end}>
          {view}
          {action}
        </div>
      )}
    </div>
  );
}

export function TableSearch({
  value,
  onValueChange,
  label,
  loading,
  shortcut = '/',
}: {
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  loading?: boolean;
  shortcut?: string | null;
}) {
  const box = useRef<HTMLSpanElement>(null);
  usePageKey(shortcut ?? undefined, () => {
    const input = box.current!.querySelector('input')!;
    input.focus();
    input.select();
  });
  return (
    <span ref={box} data-slot="table-search" className={styles.field}>
      <SearchField
        tone="surface"
        label={label}
        placeholder={label}
        loading={loading}
        value={value}
        aria-keyshortcuts={shortcut ?? undefined}
        className={styles.control}
        onChange={(event) => onValueChange(event.target.value)}
      />
      {shortcut && (
        <Kbd aria-hidden="true" className={styles.key}>
          {shortcut}
        </Kbd>
      )}
    </span>
  );
}

export type ViewColumn = { id: string; label: string; shown: boolean };

export function ViewMenu({
  columns,
  onColumnChange,
  density,
  onDensityChange,
}: {
  columns: ViewColumn[];
  onColumnChange: (id: string, shown: boolean) => void;
  density: TableDensity;
  onDensityChange: (density: TableDensity) => void;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label="View"
          leading={<SlidersHorizontal size={16} aria-hidden="true" />}
        >
          View
        </Button>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuGroup>
          <MenuLabel>Columns</MenuLabel>
          {columns.map(({ id, label, shown }) => (
            <MenuCheckboxItem
              key={id}
              checked={shown}
              onCheckedChange={(next) => onColumnChange(id, next)}
            >
              {label}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuRadioGroup
          value={density}
          onValueChange={(next) => onDensityChange(next as TableDensity)}
        >
          <MenuLabel>Row height</MenuLabel>
          <MenuRadioItem value="comfortable">Comfortable</MenuRadioItem>
          <MenuRadioItem value="compact">Compact</MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

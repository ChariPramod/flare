'use client';

import * as Radix from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronsUpDown, ChevronUp, Lock } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { focusSource } from './input-source';
import { KeyHints } from './key-hints';
import popup from './popup.module.css';
import styles from './select.module.css';
import { useField, type FieldSize, type FieldTone } from './text-field';
import field from './text-field.module.css';

export type SelectProps = Omit<ComponentProps<typeof Radix.Root>, 'dir'> & {
  id?: string;
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  leading?: ReactNode;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
};

export function Select({
  id,
  size = 'md',
  tone = 'well',
  invalid,
  leading,
  placeholder = 'Choose one',
  className = '',
  disabled,
  children,
  'aria-label': label,
  'aria-describedby': describedBy,
  ...rest
}: SelectProps) {
  const control = useField({ id, invalid });
  return (
    <Radix.Root {...rest} disabled={disabled}>
      <Radix.Trigger
        {...focusSource}
        id={control.id}
        data-slot="select"
        data-size={size}
        data-tone={tone}
        data-invalid={control.invalid || undefined}
        aria-label={label}
        aria-invalid={control.invalid || undefined}
        aria-describedby={[control.describedBy, describedBy].filter(Boolean).join(' ') || undefined}
        className={`${field.box} ${styles.trigger} ${className}`}
      >
        {leading && <span className={`${field.leading} ${styles.leading}`}>{leading}</span>}
        <span className={styles.value}>
          <Radix.Value placeholder={placeholder} />
        </span>
        <Radix.Icon asChild>
          <ChevronsUpDown size={16} aria-hidden="true" />
        </Radix.Icon>
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          data-slot="select-list"
          data-reduced="fade"
          position="popper"
          sideOffset={6}
          collisionPadding={8}
          className={styles.content}
        >
          <Radix.ScrollUpButton className={styles.scroll}>
            <ChevronUp size={16} aria-hidden="true" />
          </Radix.ScrollUpButton>
          <Radix.Viewport className={styles.viewport}>{children}</Radix.Viewport>
          <Radix.ScrollDownButton className={styles.scroll}>
            <ChevronDown size={16} aria-hidden="true" />
          </Radix.ScrollDownButton>
          <KeyHints />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export function SelectItem({
  icon,
  hint,
  className = '',
  children,
  ...rest
}: ComponentProps<typeof Radix.Item> & { icon?: ReactNode; hint?: ReactNode }) {
  return (
    <Radix.Item
      {...rest}
      data-slot="select-item"
      className={`${popup.row} ${styles.item} ${className}`}
    >
      <Radix.ItemText>
        {icon && (
          <span data-slot="select-item-icon" className={popup.icon}>
            {icon}
          </span>
        )}
        <span className={popup.text}>{children}</span>
        {hint && (
          <>
            {' '}
            <span className={styles.hint}>{hint}</span>
          </>
        )}
      </Radix.ItemText>
      <span className={popup.end}>
        {rest.disabled ? (
          <Lock size={14} aria-hidden="true" />
        ) : (
          <Radix.ItemIndicator>
            <Check size={16} aria-hidden="true" />
          </Radix.ItemIndicator>
        )}
      </span>
    </Radix.Item>
  );
}

export function SelectGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Radix.Group data-slot="select-group">
      <Radix.Label className={popup.label}>{label}</Radix.Label>
      {children}
    </Radix.Group>
  );
}

export function SelectSeparator() {
  return <Radix.Separator className={popup.separator} />;
}

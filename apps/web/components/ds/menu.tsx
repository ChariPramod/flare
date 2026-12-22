'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import './input-modality';
import { Kbd } from './kbd';
import styles from './menu.module.css';
import popup from './popup.module.css';

export const Menu = Dropdown.Root;
export const MenuTrigger = Dropdown.Trigger;
export const MenuGroup = Dropdown.Group;
export const MenuRadioGroup = Dropdown.RadioGroup;
export const MenuSub = Dropdown.Sub;

export function MenuContent({
  align = 'start',
  sideOffset = 6,
  collisionPadding = 8,
  className = '',
  ...rest
}: ComponentProps<typeof Dropdown.Content>) {
  return (
    <Dropdown.Portal>
      <Dropdown.Content
        {...rest}
        data-slot="menu"
        data-reduced="fade"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={`${styles.menu} ${className}`}
      />
    </Dropdown.Portal>
  );
}

function Face({
  icon,
  detail,
  end,
  children,
}: {
  icon?: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      {icon && (
        <span className={popup.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      <span className={popup.text}>
        {children}
        {detail && <span className={popup.detail}>{detail}</span>}
      </span>
      {end && <span className={popup.end}>{end}</span>}
    </>
  );
}

export function MenuItem({
  icon,
  detail,
  shortcut,
  tone = 'neutral',
  className = '',
  children,
  ...rest
}: ComponentProps<typeof Dropdown.Item> & {
  icon?: ReactNode;
  detail?: ReactNode;
  shortcut?: string;
  tone?: 'neutral' | 'danger';
}) {
  if (rest.asChild) {
    return (
      <Dropdown.Item
        {...rest}
        data-slot="menu-item"
        data-tone={tone}
        className={`${popup.row} ${className}`}
      >
        {children}
      </Dropdown.Item>
    );
  }
  return (
    <Dropdown.Item
      {...rest}
      data-slot="menu-item"
      data-tone={tone}
      className={`${popup.row} ${className}`}
    >
      <Face icon={icon} detail={detail} end={shortcut && <Kbd>{shortcut}</Kbd>}>
        {children}
      </Face>
    </Dropdown.Item>
  );
}

const chosen = (
  <Dropdown.ItemIndicator asChild>
    <Check size={16} aria-hidden="true" />
  </Dropdown.ItemIndicator>
);

export function MenuCheckboxItem({
  icon,
  className = '',
  children,
  onSelect,
  ...rest
}: ComponentProps<typeof Dropdown.CheckboxItem> & { icon?: ReactNode }) {
  return (
    <Dropdown.CheckboxItem
      {...rest}
      data-slot="menu-checkbox-item"
      className={`${popup.row} ${className}`}
      onSelect={(event) => {
        event.preventDefault();
        onSelect?.(event);
      }}
    >
      <Face icon={icon} end={chosen}>
        {children}
      </Face>
    </Dropdown.CheckboxItem>
  );
}

export function MenuRadioItem({
  icon,
  className = '',
  children,
  ...rest
}: ComponentProps<typeof Dropdown.RadioItem> & { icon?: ReactNode }) {
  return (
    <Dropdown.RadioItem
      {...rest}
      data-slot="menu-radio-item"
      className={`${popup.row} ${className}`}
    >
      <Face icon={icon} end={chosen}>
        {children}
      </Face>
    </Dropdown.RadioItem>
  );
}

export function MenuSubTrigger({
  icon,
  className = '',
  children,
  ...rest
}: ComponentProps<typeof Dropdown.SubTrigger> & { icon?: ReactNode }) {
  return (
    <Dropdown.SubTrigger
      {...rest}
      data-slot="menu-sub-trigger"
      className={`${popup.row} ${className}`}
    >
      <Face icon={icon} end={<ChevronRight size={16} aria-hidden="true" />}>
        {children}
      </Face>
    </Dropdown.SubTrigger>
  );
}

export function MenuSubContent({
  sideOffset = 6,
  alignOffset = -4,
  collisionPadding = 8,
  className = '',
  ...rest
}: ComponentProps<typeof Dropdown.SubContent>) {
  return (
    <Dropdown.Portal>
      <Dropdown.SubContent
        {...rest}
        data-slot="menu"
        data-reduced="fade"
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={`${styles.menu} ${className}`}
      />
    </Dropdown.Portal>
  );
}

export function MenuLabel({ className = '', ...rest }: ComponentProps<typeof Dropdown.Label>) {
  return (
    <Dropdown.Label {...rest} data-slot="menu-label" className={`${popup.label} ${className}`} />
  );
}

export function MenuSeparator({
  className = '',
  ...rest
}: ComponentProps<typeof Dropdown.Separator>) {
  return (
    <Dropdown.Separator
      {...rest}
      data-slot="menu-separator"
      className={`${popup.separator} ${className}`}
    />
  );
}

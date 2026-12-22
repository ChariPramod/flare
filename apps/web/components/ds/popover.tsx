'use client';

import * as RadixPopover from '@radix-ui/react-popover';
import { X } from 'lucide-react';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { IconButton } from './button';
import './input-modality';
import styles from './popover.module.css';

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;
export const PopoverClose = RadixPopover.Close;

export function PopoverHeader({
  id,
  title,
  description,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div data-slot="popover-header" className={styles.header}>
      <div className={styles.words}>
        <p id={id} className={styles.title}>
          {title}
        </p>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      <PopoverClose asChild>
        <IconButton label="Close" size="xs" className={styles.close}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </PopoverClose>
    </div>
  );
}

export function PopoverArrow() {
  return (
    <svg
      data-slot="popover-arrow"
      className={styles.arrow}
      width="16"
      height="8"
      viewBox="0 0 16 8"
      aria-hidden="true"
    >
      <path d="M0 -1H16V0C13 0 12 1 11 2L9.1 5.4C8.6 6.2 7.4 6.2 6.9 5.4L5 2C4 1 3 0 0 0Z" />
      <path d="M0 0.5C3 0.5 4 1.2 5 2.4L6.9 5.8C7.4 6.6 8.6 6.6 9.1 5.8L11 2.4C12 1.2 13 0.5 16 0.5" />
    </svg>
  );
}

export function PopoverContent({
  align = 'start',
  sideOffset = 6,
  collisionPadding = 8,
  arrow = false,
  title,
  description,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof RadixPopover.Content>, 'title'> & {
  arrow?: boolean;
  title?: ReactNode;
  description?: ReactNode;
}) {
  const titleId = useId();
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        aria-labelledby={title ? titleId : undefined}
        {...rest}
        data-slot="popover"
        data-reduced="fade"
        data-arrow={arrow || undefined}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        arrowPadding={12}
        className={`${styles.popover} ${className}`}
      >
        {title && <PopoverHeader id={titleId} title={title} description={description} />}
        {children}
        {arrow && (
          <RadixPopover.Arrow asChild>
            <PopoverArrow />
          </RadixPopover.Arrow>
        )}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
}

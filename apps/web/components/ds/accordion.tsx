'use client';

import * as Primitive from '@radix-ui/react-accordion';
import { ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import styles from './accordion.module.css';

export function Accordion({ className = '', ...rest }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root data-slot="accordion" {...rest} className={`${styles.root} ${className}`} />
  );
}

export function AccordionItem({
  className = '',
  ...rest
}: Omit<ComponentProps<typeof Primitive.Item>, 'asChild'>) {
  return (
    <Primitive.Item
      data-slot="accordion-item"
      {...rest}
      className={`${styles.item} ${className}`}
    />
  );
}

export function AccordionTrigger({
  icon,
  description,
  trailing,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Trigger>, 'asChild'> & {
  icon?: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <Primitive.Header className={styles.header}>
      <Primitive.Trigger
        data-slot="accordion-trigger"
        {...rest}
        className={`${styles.trigger} ${className}`}
      >
        {icon && <span className={styles.icon}>{icon}</span>}
        <span className={styles.text}>
          <span className={styles.title}>{children}</span>
          {description !== undefined && <span className={styles.description}>{description}</span>}
        </span>
        {trailing !== undefined && <span className={styles.trailing}>{trailing}</span>}
        <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
      </Primitive.Trigger>
    </Primitive.Header>
  );
}

export function AccordionContent({
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Primitive.Content>, 'asChild' | 'forceMount'>) {
  return (
    <Primitive.Content
      data-slot="accordion-content"
      {...rest}
      forceMount
      className={styles.content}
    >
      <div className={styles.rows}>
        <div className={styles.clip}>
          <div className={`${styles.body} ${className}`}>{children}</div>
        </div>
      </div>
    </Primitive.Content>
  );
}

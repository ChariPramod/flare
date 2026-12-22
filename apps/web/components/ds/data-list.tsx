import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import styles from './data-list.module.css';

export function DataList({
  title,
  count,
  action,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<'section'>, 'title'> & {
  title?: string;
  count?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      {...rest}
      data-slot="data-list"
      className={`${styles.root} ${className}`}
    >
      {title && (
        <header className={styles.header}>
          <h3>{title}</h3>
          {count !== undefined && <span className={styles.count}>{count}</span>}
          {action}
        </header>
      )}
      <ul className={styles.list}>{children}</ul>
    </section>
  );
}

export type DataListItemProps = Omit<ComponentProps<'li'>, 'title' | 'children'> & {
  title: ReactNode;
  badge?: ReactNode;
  detail?: ReactNode;
  leading?: ReactNode;
  status?: ReactNode;
  value?: ReactNode;
  action?: ReactNode;
  href?: string;
};

export function DataListItem({
  title,
  badge,
  detail,
  leading,
  status,
  value,
  action,
  href,
  className = '',
  ...rest
}: DataListItemProps) {
  return (
    <li
      {...rest}
      data-slot="data-list-item"
      data-opens={href !== undefined || undefined}
      className={`${styles.item} ${className}`}
    >
      {leading && (
        <span data-slot="data-list-leading" className={styles.leading}>
          {leading}
        </span>
      )}
      <span className={styles.words}>
        <span className={styles.name}>
          {href === undefined ? (
            <span className={styles.title}>{title}</span>
          ) : (
            <Link href={href} className={styles.title}>
              {title}
            </Link>
          )}
          {badge}
        </span>
        {detail && (
          <span data-slot="data-list-detail" className={styles.detail}>
            {detail}
          </span>
        )}
      </span>
      {status && <span className={styles.status}>{status}</span>}
      {value !== undefined && (
        <span data-slot="data-list-value" className={styles.value}>
          {value}
        </span>
      )}
      {action && <span className={styles.action}>{action}</span>}
      {href !== undefined && !action && (
        <ChevronRight size={16} aria-hidden="true" className={styles.chevron} />
      )}
    </li>
  );
}

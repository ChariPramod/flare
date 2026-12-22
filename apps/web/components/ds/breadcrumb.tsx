import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps } from 'react';
import styles from './breadcrumb.module.css';

export type Crumb = { label: string; href?: string };

export type BreadcrumbProps = Omit<ComponentProps<'nav'>, 'children'> & { items: Crumb[] };

export function Breadcrumb({ items, className = '', ...rest }: BreadcrumbProps) {
  return (
    <nav
      aria-label="Breadcrumb"
      {...rest}
      data-slot="breadcrumb"
      className={`${styles.nav} ${className}`}
    >
      <ol>
        {items.map(({ label, href }, index) => {
          const last = index === items.length - 1;
          return (
            <li
              key={`${index}-${label}`}
              data-slot="breadcrumb-item"
              data-current={last || undefined}
            >
              {index > 0 && <ChevronRight size={14} strokeWidth={1.6} aria-hidden="true" />}
              {href !== undefined && !last ? (
                <Link href={href}>{label}</Link>
              ) : (
                <span aria-current={last ? 'page' : undefined}>{label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

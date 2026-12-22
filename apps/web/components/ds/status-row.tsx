import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { StatusDot, type DotTone } from './status-dot';
import styles from './status-row.module.css';

export type StatusRowProps = Omit<ComponentProps<'div'>, 'children' | 'ref'> & {
  name: ReactNode;
  status: ReactNode;
  tone?: DotTone;
  href?: string;
};

export function StatusRow({
  name,
  status,
  tone = 'faint',
  href,
  className = '',
  ...rest
}: StatusRowProps) {
  const shared = {
    ...rest,
    'data-slot': 'status-row',
    'data-tone': tone,
    className: `${styles.row} ${className}`,
  };
  const content = (
    <>
      <StatusDot tone={tone} />
      <span data-slot="status-row-name" className={styles.name}>
        {name}
      </span>
      <span data-slot="status-row-status" className={styles.status}>
        {status}
      </span>
    </>
  );
  if (href === undefined) return <div {...shared}>{content}</div>;
  return (
    <Link {...(shared as unknown as ComponentProps<typeof Link>)} href={href}>
      {content}
    </Link>
  );
}

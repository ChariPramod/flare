'use client';
import { useId, type ComponentProps, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import { IconButton } from '../../ds/button';
import { useDelayed } from '../../ds/delayed';
import { NavLabel } from '../../ds/nav-row';
import { Skeleton } from '../../ds/skeleton';
import { StatusDot, type DotTone } from '../../ds/status-dot';
import styles from './sections.module.css';

export function Section({
  label,
  note,
  action,
  children,
}: {
  label: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className={styles.section} role="group" aria-labelledby={id}>
      <NavLabel id={id} note={note} action={action}>
        {label}
      </NavLabel>
      {children}
    </div>
  );
}

export type Query<T> = { data: T | undefined; isError: boolean; isPending: boolean };
export function QuerySection<T>({
  query,
  empty,
  isEmpty,
  note,
  children,
  ...section
}: {
  query: Query<T>;
  label: string;
  empty: string;
  isEmpty: (data: T) => boolean;
  note?: (data: T) => ReactNode;
  action?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { data } = query;
  if (data === undefined && !query.isPending) return null;
  return (
    <Section {...section} note={data !== undefined && !isEmpty(data) && note?.(data)}>
      {data === undefined ? (
        <Waiting />
      ) : isEmpty(data) ? (
        <p className={styles.quiet}>{empty}</p>
      ) : (
        children(data)
      )}
    </Section>
  );
}

function Waiting() {
  const shown = useDelayed(true);
  return (
    <div className={styles.waiting} aria-hidden="true" data-shown={shown || undefined}>
      {['82%', '64%', '73%'].map((width) => (
        <span key={width}>
          <Skeleton shape="text" width={width} />
        </span>
      ))}
    </div>
  );
}

export function FreshLink({
  href,
  ...props
}: Omit<ComponentProps<'a'>, 'href'> & { href: string }) {
  const path = usePathname();
  return path === href.split('?')[0] ? (
    <a href={href} {...props} />
  ) : (
    <Link href={href} {...props} />
  );
}

export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton label={label} size="xs" className={styles.add} onClick={onClick}>
      <Plus strokeWidth={1.6} aria-hidden="true" />
    </IconButton>
  );
}
export function AddLink({ label, href }: { label: string; href: string }) {
  return (
    <FreshLink className={styles.addLink} aria-label={label} href={href}>
      <Plus size={16} strokeWidth={1.6} aria-hidden="true" />
    </FreshLink>
  );
}

export const Rows = ({ children }: { children: ReactNode }) => (
  <ul className={styles.rows}>{children}</ul>
);

export function Row({
  title,
  detail,
  trailing,
  leading,
  href,
  fresh,
  selected,
  mono,
}: {
  title: string;
  detail?: ReactNode;
  trailing?: ReactNode;
  leading?: ReactNode;
  href?: string;
  fresh?: boolean;
  selected?: boolean;
  mono?: boolean;
}) {
  const body = (
    <>
      {leading !== undefined && (
        <span aria-hidden="true" className={styles.leading}>
          {leading}
        </span>
      )}
      <span className={styles.text}>
        <span className={styles.title} title={title} data-mono={mono || undefined}>
          {title}
        </span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {trailing !== undefined && trailing !== null && (
        <span className={styles.trailing}>{trailing}</span>
      )}
    </>
  );
  const shared = {
    className: styles.row,
    'data-tall': detail ? '' : undefined,
    'aria-current': selected ? ('true' as const) : undefined,
  };
  return (
    <li>
      {!href ? (
        <div {...shared}>{body}</div>
      ) : fresh ? (
        <FreshLink {...shared} href={href}>
          {body}
        </FreshLink>
      ) : (
        <Link {...shared} href={href}>
          {body}
        </Link>
      )}
    </li>
  );
}

export function More({ href, shown, total }: { href: string; shown: number; total: number }) {
  if (total <= shown) return null;
  return (
    <Link className={styles.more} href={href}>
      View all {total.toLocaleString()}
    </Link>
  );
}

export type Tone = DotTone | 'ink' | 'soft';
export const Dot = ({ tone }: { tone: Tone }) =>
  tone === 'ink' || tone === 'soft' ? (
    <StatusDot className={tone === 'ink' ? styles.ink : styles.soft} />
  ) : (
    <StatusDot tone={tone} />
  );

export const State = ({ tone, children }: { tone: 'sage' | 'amber' | 'red'; children: string }) => (
  <span className={styles.state} data-tone={tone}>
    <Dot tone={tone} />
    {children}
  </span>
);

export function SegmentedBar({
  parts,
  label,
}: {
  parts: { value: number; tone: Tone }[];
  label: string;
}) {
  return (
    <div className={styles.segments} role="img" aria-label={label}>
      {parts
        .filter((part) => part.value > 0)
        .map((part) => (
          <span key={part.tone} data-tone={part.tone} style={{ flexGrow: part.value }} />
        ))}
    </div>
  );
}

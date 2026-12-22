'use client';
import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import type { Tone } from './charts';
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
      <div className={styles.label}>
        <span id={id}>{label}</span>
        {note && <span className={styles.note}>{note}</span>}
        {action}
      </div>
      {children}
    </div>
  );
}

type Query<T> = { data: T | undefined; isError: boolean; isPending: boolean };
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
        <Skeleton />
      ) : isEmpty(data) ? (
        <p className={styles.quiet}>{empty}</p>
      ) : (
        children(data)
      )}
    </Section>
  );
}

function Skeleton() {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
}

export function FreshLink({
  href,
  ...props
}: {
  href: string;
  className?: string;
  'aria-label'?: string;
  children: ReactNode;
}) {
  const path = usePathname();
  return path === href.split('?')[0] ? (
    <a href={href} {...props} />
  ) : (
    <Link href={href} {...props} />
  );
}

export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.iconButton} aria-label={label} onClick={onClick}>
      <Plus size={16} strokeWidth={1.6} aria-hidden="true" />
    </button>
  );
}
export function AddLink({ label, href }: { label: string; href: string }) {
  return (
    <FreshLink className={styles.iconButton} aria-label={label} href={href}>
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
}: {
  title: string;
  detail?: ReactNode;
  trailing?: ReactNode;
  leading?: ReactNode;
  href?: string;
  fresh?: boolean;
  selected?: boolean;
}) {
  const body = (
    <>
      {leading}
      <span className={styles.text}>
        <span className={styles.title} title={title}>
          {title}
        </span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {trailing !== undefined && <span className={styles.trailing}>{trailing}</span>}
    </>
  );
  const className = `${styles.row} ${detail ? styles.tall : ''}`;
  return (
    <li>
      {!href ? (
        <div className={className}>{body}</div>
      ) : fresh ? (
        <FreshLink className={className} href={href}>
          {body}
        </FreshLink>
      ) : (
        <Link className={className} href={href} aria-current={selected ? 'true' : undefined}>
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

export const Dot = ({ tone }: { tone: Tone }) => (
  <i className={styles.dot} data-tone={tone} aria-hidden="true" />
);

export const State = ({ tone, children }: { tone: 'sage' | 'amber' | 'red'; children: string }) => (
  <span className={styles.state} data-tone={tone}>
    <Dot tone={tone} />
    {children}
  </span>
);

export function Toggle({
  label,
  on,
  busy,
  onChange,
}: {
  label: string;
  on: boolean;
  busy: boolean;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      aria-busy={busy}
      className={styles.toggle}
      onClick={() => {
        if (!busy) onChange();
      }}
    />
  );
}

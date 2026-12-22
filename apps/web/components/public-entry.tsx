import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandMark } from './brand-mark';
import styles from './public-entry.module.css';

export function EntryPage({
  title,
  description,
  icon,
  footnote,
  home = true,
  size = 'narrow',
  arriving = false,
  className = '',
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  footnote?: ReactNode;
  home?: boolean;
  size?: 'narrow' | 'wide';
  arriving?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const brand = (
    <>
      <span className={styles.mark}>
        <BrandMark />
      </span>
      Flare
    </>
  );
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        {home ? (
          <Link href="/" className={styles.brand} aria-label="Flare home">
            {brand}
          </Link>
        ) : (
          <span className={styles.brand}>{brand}</span>
        )}
      </header>
      <section className={`${styles.card} ${className}`} data-size={size}>
        <div className={styles.body} data-arriving={arriving || undefined}>
          <span className={styles.tile} data-brand={icon ? undefined : ''} aria-hidden="true">
            {icon ?? <BrandMark size={20} />}
          </span>
          <h1 className={styles.title}>{title}</h1>
          {description && <p className={styles.description}>{description}</p>}
          {children}
          {footnote && <div className={styles.footnote}>{footnote}</div>}
        </div>
      </section>
    </main>
  );
}

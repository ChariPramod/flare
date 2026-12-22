import { ArrowRight, ArrowUpRight } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import styles from './text-link.module.css';

export type TextLinkProps = Omit<ComponentProps<'a'>, 'href'> & {
  href?: string;
  variant?: 'inline' | 'standalone' | 'quiet' | 'inherit';
  arrow?: boolean;
  external?: boolean;
  disabled?: boolean;
};

export function TextLink({
  href,
  arrow = false,
  external = false,
  variant = arrow || external ? 'standalone' : 'inline',
  disabled = false,
  className = '',
  children,
  ...rest
}: TextLinkProps) {
  const shared = {
    'data-slot': 'text-link',
    ...rest,
    'data-variant': variant,
    className: `${styles.link} ${className}`,
  };
  const Arrow = external ? ArrowUpRight : ArrowRight;
  const content: ReactNode = (
    <>
      <span className={styles.words}>{children}</span>
      {(arrow || external) && (
        <span className={styles.end}>
          {'\u2060'}
          <Arrow aria-hidden="true" />
          {external && <span className="visually-hidden"> (opens in a new tab)</span>}
        </span>
      )}
    </>
  );
  if (href === undefined) {
    return (
      <button
        {...(shared as unknown as ComponentProps<'button'>)}
        type="button"
        disabled={disabled}
      >
        {content}
      </button>
    );
  }
  if (external) {
    return (
      <a target="_blank" rel="noreferrer" {...shared} href={href}>
        {content}
      </a>
    );
  }
  return (
    <Link {...shared} href={href}>
      {content}
    </Link>
  );
}

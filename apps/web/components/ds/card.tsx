import Link from 'next/link';
import type { ComponentProps, ReactNode, Ref } from 'react';
import styles from './card.module.css';

export type CardProps = Omit<ComponentProps<'div'>, 'ref'> & {
  ref?: Ref<HTMLElement>;
  tone?: 'default' | 'inverse';
  href?: string;
  selected?: boolean;
};

export function Card({
  ref,
  tone = 'default',
  href,
  selected,
  className = '',
  children,
  ...rest
}: CardProps) {
  const shared = {
    ...rest,
    'data-slot': 'card',
    'data-tone': selected ? 'inverse' : tone,
    'data-interactive': href !== undefined || selected !== undefined || undefined,
    className: `${styles.card} ${className}`,
  };
  if (href !== undefined) {
    return (
      <Link
        {...(shared as unknown as ComponentProps<typeof Link>)}
        ref={ref as Ref<HTMLAnchorElement>}
        href={href}
      >
        {children}
      </Link>
    );
  }
  if (selected !== undefined) {
    return (
      <button
        {...(shared as ComponentProps<'button'>)}
        ref={ref as Ref<HTMLButtonElement>}
        type="button"
        aria-pressed={selected}
      >
        {children}
      </button>
    );
  }
  return (
    <div {...shared} ref={ref as Ref<HTMLDivElement>}>
      {children}
    </div>
  );
}

type HeaderProps = Omit<ComponentProps<'div'>, 'title'> & {
  title: ReactNode;
  description?: ReactNode;
  leading?: ReactNode;
  action?: ReactNode;
};

export function CardHeader({
  title,
  description,
  leading,
  action,
  className = '',
  ...rest
}: HeaderProps) {
  return (
    <div {...rest} data-slot="card-header" className={`${styles.header} ${className}`}>
      {leading}
      <div className={styles.heading}>
        <h3 data-slot="card-title">{title}</h3>
        {description && <p data-slot="card-description">{description}</p>}
      </div>
      {action && (
        <div data-slot="card-action" className={styles.action}>
          {action}
        </div>
      )}
    </div>
  );
}

export function CardFooter({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="card-footer" className={`${styles.footer} ${className}`} />;
}

export function Tray({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="tray" className={`${styles.tray} ${className}`} />;
}

export function TrayHeader({ className = '', ...rest }: HeaderProps) {
  return <CardHeader {...rest} className={`${styles.trayHeader} ${className}`} />;
}

export function TrayCards({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="tray-cards" className={`${styles.trayCards} ${className}`} />;
}

export function TrayFooter({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div {...rest} data-slot="tray-footer" className={`${styles.trayFooter} ${className}`} />;
}

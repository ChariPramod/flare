'use client';

import Link from 'next/link';
import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { Kbd } from './kbd';
import { Spinner } from './spinner';
import { useDelayed } from './delayed';
import styles from './button.module.css';

export type ButtonVariant =
  'primary' | 'secondary' | 'outline' | 'ghost' | 'dashed' | 'danger' | 'danger-outline';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type ButtonLook = {
  variant?: ButtonVariant;
  size?: ButtonSize;
};
export type ButtonProps = ComponentProps<'button'> &
  ButtonLook & {
    href?: string;
    loading?: boolean;
    block?: boolean;
    leading?: ReactNode;
    trailing?: ReactNode;
    shortcut?: string;
  };

export function buttonLook(variant: ButtonVariant, size: ButtonSize, className = '') {
  const kind = variant === 'primary' || variant === 'danger' ? styles.solid : styles.flat;
  return {
    'data-variant': variant,
    'data-size': size,
    className: `pressable ${styles.root} ${kind} ${className}`,
  };
}

type BaseProps = ComponentProps<'button'> & ButtonLook & { href?: string; loading?: boolean };

export function ButtonBase({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled = false,
  href,
  type = 'button',
  className,
  onClick,
  children,
  ...rest
}: BaseProps) {
  const shown = useDelayed(loading);
  const waiting = loading || shown;
  const shared = {
    'data-slot': 'button',
    ...rest,
    ...buttonLook(variant, size, className),
    'data-disabled': disabled || undefined,
    'data-loading': shown || undefined,
    'aria-busy': waiting || rest['aria-busy'] || undefined,
    'aria-disabled':
      waiting || (href !== undefined && disabled) || rest['aria-disabled'] || undefined,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (waiting) {
        event.preventDefault();
        event.stopPropagation();
      } else onClick?.(event);
    },
  };
  const content = (
    <>
      {children}
      {waiting && (
        <span className={styles.spinner} aria-hidden="true">
          <Spinner size={16} label={null} />
        </span>
      )}
    </>
  );
  if (href === undefined) {
    return (
      <button {...shared} type={type} disabled={disabled}>
        {content}
      </button>
    );
  }
  const link = shared as unknown as ComponentProps<'a'>;
  if (disabled) {
    return (
      <a {...link} role="link" onClick={undefined}>
        {content}
      </a>
    );
  }
  return (
    <Link {...link} href={href}>
      {content}
    </Link>
  );
}

export function Button({
  block = false,
  leading,
  trailing,
  shortcut,
  children,
  ...rest
}: ButtonProps) {
  return (
    <ButtonBase
      aria-keyshortcuts={shortcut}
      {...rest}
      data-block={block || undefined}
      data-leading={leading ? '' : undefined}
      data-trailing={trailing ? '' : undefined}
    >
      <span className={styles.content}>
        {leading && (
          <span data-slot="button-leading" className={styles.icon}>
            {leading}
          </span>
        )}
        <span data-slot="button-label" className={styles.label}>
          {children}
        </span>
        {shortcut && (
          <Kbd variant="plain" aria-hidden="true" className={styles.shortcut}>
            {shortcut}
          </Kbd>
        )}
        {trailing && (
          <span data-slot="button-trailing" className={styles.icon}>
            {trailing}
          </span>
        )}
      </span>
    </ButtonBase>
  );
}

export type IconButtonProps = Omit<ButtonProps, 'leading' | 'trailing' | 'block'> & {
  label: string;
};

export function IconButton({
  label,
  shortcut,
  variant = 'ghost',
  className = '',
  children,
  ...rest
}: IconButtonProps) {
  return (
    <ButtonBase
      data-slot="icon-button"
      aria-keyshortcuts={shortcut}
      {...rest}
      variant={variant}
      aria-label={label}
      className={`${styles.square} ${className}`}
    >
      <span className={styles.content}>{children}</span>
    </ButtonBase>
  );
}

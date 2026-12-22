import type { ComponentProps } from 'react';
import styles from './kbd.module.css';

export type KbdProps = ComponentProps<'kbd'> & {
  keys?: string[];
  variant?: 'boxed' | 'plain';
};

export function Kbd({ keys, variant, className = '', children, ...rest }: KbdProps) {
  if (keys) {
    return (
      <kbd {...rest} data-slot="kbd-group" className={`${styles.group} ${className}`}>
        {keys.map((key, index) => (
          <kbd
            key={`${key}-${index}`}
            data-slot="kbd"
            data-variant={variant}
            className={styles.kbd}
          >
            {key}
          </kbd>
        ))}
      </kbd>
    );
  }
  return (
    <kbd {...rest} data-slot="kbd" data-variant={variant} className={`${styles.kbd} ${className}`}>
      {children}
    </kbd>
  );
}

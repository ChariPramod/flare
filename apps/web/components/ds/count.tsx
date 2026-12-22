import type { ComponentProps } from 'react';
import styles from './count.module.css';
import { AnimatedNumber } from './motion';

export type CountProps = Omit<ComponentProps<'span'>, 'children'> & {
  value: number;
  variant?: 'plain' | 'soft' | 'attention';
  label?: string;
};

export function Count({ value, variant = 'plain', label, className = '', ...rest }: CountProps) {
  return (
    <span
      {...rest}
      data-slot="count"
      data-variant={variant}
      className={`${styles.count} ${className}`}
    >
      <AnimatedNumber value={value} motion="change" />
      {label && <span className="visually-hidden"> {label}</span>}
    </span>
  );
}

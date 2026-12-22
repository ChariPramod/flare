import type { ComponentProps } from 'react';
import styles from './button-group.module.css';

export type ButtonGroupProps = Omit<ComponentProps<'div'>, 'role'> & {
  label: string;
  shape?: 'pill' | 'square';
};

export function ButtonGroup({ label, shape = 'pill', className = '', ...rest }: ButtonGroupProps) {
  return (
    <div
      {...rest}
      role="group"
      aria-label={label}
      data-slot="button-group"
      data-shape={shape}
      className={`${styles.group} ${className}`}
    />
  );
}

export function ButtonGroupText({ className = '', ...rest }: ComponentProps<'span'>) {
  return <span {...rest} data-slot="button-group-text" className={`${styles.text} ${className}`} />;
}

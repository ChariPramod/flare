import type { ComponentProps, ReactNode } from 'react';
import { CopyButton } from './copy-button';
import styles from './key-value-list.module.css';

export function KeyValueList({ className = '', ...rest }: ComponentProps<'dl'>) {
  return <dl {...rest} data-slot="key-value-list" className={`${styles.list} ${className}`} />;
}

export type KeyValueProps = Omit<ComponentProps<'div'>, 'children'> & {
  label: string;
  children: ReactNode;
  mono?: boolean;
  copy?: string;
};

export function KeyValue({
  label,
  children,
  mono = false,
  copy,
  className = '',
  ...rest
}: KeyValueProps) {
  return (
    <div
      {...rest}
      data-slot="key-value"
      data-copy={copy !== undefined || undefined}
      className={`${styles.row} ${className}`}
    >
      <dt data-slot="key-value-label">{label}</dt>
      <dd data-slot="key-value-value" data-mono={mono || undefined}>
        <span className={styles.value}>{children}</span>
        {copy !== undefined && (
          <CopyButton value={copy} label={`Copy ${label}`} size="xs" className={styles.copy} />
        )}
      </dd>
    </div>
  );
}

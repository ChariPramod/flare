import { CloudOff, Inbox, SearchX } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import styles from './empty-state.module.css';

const kinds = {
  first: { Icon: Inbox, title: undefined, role: undefined },
  'no-results': { Icon: SearchX, title: 'Nothing matches these filters', role: 'status' },
  failure: { Icon: CloudOff, title: 'We could not load this', role: 'alert' },
} as const;

export type EmptyStateProps = Omit<ComponentProps<'div'>, 'title'> & {
  kind?: keyof typeof kinds;
  size?: 'md' | 'compact';
  icon?: ReactNode;
  picture?: ReactNode;
  title?: ReactNode;
  action?: ReactNode;
  secondary?: ReactNode;
  headingLevel?: 1 | 2 | 3 | 4;
};

export function EmptyState({
  kind = 'first',
  size = 'md',
  icon,
  picture,
  title,
  action,
  secondary,
  headingLevel = 3,
  className = '',
  children,
  ...rest
}: EmptyStateProps) {
  const { Icon, title: usual, role } = kinds[kind];
  const Heading = `h${headingLevel}` as const;
  const heading = title ?? usual;
  return (
    <div
      role={role}
      {...rest}
      data-slot="empty-state"
      data-kind={kind}
      data-size={size}
      className={`${styles.root} ${className}`}
    >
      {picture ? (
        <span data-slot="empty-state-picture" className={styles.picture} aria-hidden="true">
          {picture}
        </span>
      ) : (
        <span data-slot="empty-state-icon" className={styles.icon} aria-hidden="true">
          {icon ?? <Icon />}
        </span>
      )}
      {heading && (
        <Heading data-slot="empty-state-title" className={styles.title}>
          {heading}
        </Heading>
      )}
      {children && (
        <p data-slot="empty-state-body" className={styles.body}>
          {children}
        </p>
      )}
      {(action || secondary) && (
        <div data-slot="empty-state-actions" className={styles.actions}>
          {action}
          {secondary}
        </div>
      )}
    </div>
  );
}

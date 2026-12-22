'use client';

import { ChevronsUpDown } from 'lucide-react';
import { useId, type ComponentProps } from 'react';
import { Avatar } from './avatar';
import { formatNumber } from './motion';
import styles from './person-card.module.css';
import { Progress } from './progress';

export type Quota = { used: number; limit: number };

export type PersonCardProps = Omit<ComponentProps<'button'>, 'children'> & {
  name: string;
  role: string;
  organization: string;
  quota?: Quota | null;
  collapsed?: boolean;
};

export function PersonCard({
  name,
  role,
  organization,
  quota,
  collapsed = false,
  className = '',
  ...rest
}: PersonCardProps) {
  const description = useId();
  return (
    <button
      type="button"
      aria-label={`${name}, ${role}, ${organization}`}
      aria-describedby={quota ? description : undefined}
      {...rest}
      data-slot="person-card"
      data-collapsed={collapsed || undefined}
      className={`${styles.card} ${className}`}
    >
      <span className={styles.person}>
        <Avatar name={name} tone="sage" decorative className={styles.avatar} />
        <span data-fades className={styles.words}>
          <span className={styles.name}>{name}</span>
          <span className={styles.detail}>
            {role} · {organization}
          </span>
        </span>
        <ChevronsUpDown
          data-fades
          size={16}
          strokeWidth={1.6}
          aria-hidden="true"
          className={styles.chevrons}
        />
      </span>
      {quota !== null && (
        <span className={styles.fold}>
          <span className={styles.clip}>
            <span
              data-fades
              data-used={quota && quota.used > 0 ? '' : undefined}
              aria-hidden="true"
              className={styles.quota}
            >
              {quota && (
                <Progress
                  label="Today"
                  value={quota.used}
                  max={quota.limit}
                  tone="quota"
                  size="sm"
                  labelled
                />
              )}
            </span>
          </span>
        </span>
      )}
      {quota && (
        <span id={description} className="visually-hidden">
          {formatNumber(quota.used)} of {formatNumber(quota.limit)} emails sent in the last 24 hours
        </span>
      )}
    </button>
  );
}

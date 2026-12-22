'use client';

import Link from 'next/link';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import styles from './activity-feed.module.css';

export type ActivityItem = {
  id: string;
  icon: ReactNode;
  text: ReactNode;
  time: string;
  dateTime?: string;
  failed?: boolean;
  href?: string;
};
export type ActivityGroup = { label: string; items: ActivityItem[] };

export type ActivityFeedProps = Omit<ComponentProps<'div'>, 'children'> & {
  groups: ActivityGroup[];
};

export function ActivityFeed({ groups, className = '', ...rest }: ActivityFeedProps) {
  const id = useId();
  const [first] = useState(
    () => new Set(groups.flatMap((group) => group.items.map((item) => item.id))),
  );
  return (
    <div {...rest} data-slot="activity-feed" className={`${styles.feed} ${className}`}>
      {groups.map((group, index) => (
        <div key={group.label} data-slot="activity-group">
          <h3 id={`${id}-${index}`} className={styles.label}>
            {group.label}
          </h3>
          <ul aria-labelledby={`${id}-${index}`} className={styles.list}>
            {group.items.map((item) => (
              <ActivityRow key={item.id} {...item} arrived={!first.has(item.id)} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function ActivityRow({
  icon,
  text,
  time,
  dateTime,
  failed,
  href,
  arrived,
}: ActivityItem & { arrived: boolean }) {
  const content = (
    <>
      {arrived && <span aria-hidden="true" data-reduced="fade" className={styles.tint} />}
      <span aria-hidden="true" className={styles.icon}>
        {icon}
      </span>
      <span data-slot="activity-text" className={styles.text}>
        {text}
      </span>
      <time dateTime={dateTime} className={styles.time}>
        {time}
      </time>
    </>
  );
  return (
    <li
      data-slot="activity-item"
      data-failed={failed || undefined}
      data-arrived={arrived || undefined}
      data-reduced="fade"
      className={styles.item}
    >
      <div className={styles.clip}>
        {href === undefined ? (
          <div className={styles.row}>{content}</div>
        ) : (
          <Link href={href} className={styles.row}>
            {content}
          </Link>
        )}
      </div>
    </li>
  );
}

'use client';

import Link from 'next/link';
import { useId, type ComponentProps, type ReactNode } from 'react';
import styles from './activity-feed.module.css';
import { hasLeft, useLiveRows, type LivePhase } from './live-rows';
import live from './live-rows.module.css';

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
  icons?: 'plain' | 'tile';
};

const flatten = (groups: ActivityGroup[]) =>
  groups.flatMap(({ label, items }) => items.map((item) => ({ ...item, group: label })));

export function ActivityFeed({
  groups,
  icons = 'plain',
  className = '',
  ...rest
}: ActivityFeedProps) {
  const id = useId();
  const { rows, drop } = useLiveRows(groups, flatten);
  const labels = [...new Set(rows.map(({ item }) => item.group))];
  return (
    <div
      {...rest}
      data-slot="activity-feed"
      data-icons={icons}
      className={`${styles.feed} ${className}`}
    >
      {labels.map((label, index) => (
        <div key={label} data-slot="activity-group">
          <h3 id={`${id}-${index}`} className={styles.label}>
            {label}
          </h3>
          <ul aria-labelledby={`${id}-${index}`} className={styles.list}>
            {rows
              .filter(({ item }) => item.group === label)
              .map(({ item, phase }) => (
                <ActivityRow key={item.id} {...item} phase={phase} onLeft={() => drop(item.id)} />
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
  phase,
  onLeft,
}: ActivityItem & { phase: LivePhase; onLeft: () => void }) {
  const content = (
    <>
      {phase === 'arrived' && <span aria-hidden="true" data-reduced="fade" className={live.tint} />}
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
      data-live={phase}
      data-reduced="fade"
      inert={phase === 'leaving'}
      className={`${live.row} ${styles.item}`}
      onAnimationEnd={(event) => hasLeft(event) && onLeft()}
    >
      <div className={live.clip}>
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

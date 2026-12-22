import type { ComponentProps, ReactNode } from 'react';
import styles from './event-timeline.module.css';
import type { DotTone } from './status-dot';

export function EventTimeline({ className = '', ...rest }: ComponentProps<'ol'>) {
  return <ol {...rest} data-slot="event-timeline" className={`${styles.list} ${className}`} />;
}

export type TimelineEventProps = Omit<ComponentProps<'li'>, 'children'> & {
  name: ReactNode;
  time?: string;
  dateTime?: string;
  detail?: ReactNode;
  tone?: DotTone;
  pending?: boolean;
};

export function TimelineEvent({
  name,
  time,
  dateTime,
  detail,
  tone = 'faint',
  pending = false,
  className = '',
  ...rest
}: TimelineEventProps) {
  return (
    <li
      {...rest}
      data-slot="timeline-event"
      data-tone={tone}
      data-pending={pending || undefined}
      className={`${styles.event} ${className}`}
    >
      <span aria-hidden="true" className={styles.marker} />
      <span className={styles.text}>
        <span data-slot="timeline-event-name" className={styles.name}>
          {name}
        </span>
        {detail && (
          <span data-slot="timeline-event-detail" className={styles.detail}>
            {detail}
          </span>
        )}
      </span>
      {time && (
        <time dateTime={dateTime} className={styles.time}>
          {time}
        </time>
      )}
    </li>
  );
}

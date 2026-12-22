import type { ComponentProps, ReactNode } from 'react';
import styles from './event-timeline.module.css';
import live from './live-rows.module.css';
import type { DotTone } from './status-dot';
import { Tooltip } from './tooltip';

export function EventTimeline({ className = '', ...rest }: ComponentProps<'ol'>) {
  return <ol {...rest} data-slot="event-timeline" className={`${styles.list} ${className}`} />;
}

export type TimelineEventProps = Omit<ComponentProps<'li'>, 'children'> & {
  name: ReactNode;
  time?: string;
  dateTime?: string;
  exactTime?: string;
  detail?: ReactNode;
  tone?: DotTone;
  current?: boolean;
  pending?: boolean;
  arrived?: boolean;
};

export function TimelineEvent({
  name,
  time,
  dateTime,
  exactTime,
  detail,
  tone = 'faint',
  current = false,
  pending = false,
  arrived = false,
  className = '',
  ...rest
}: TimelineEventProps) {
  const clock = (
    <time dateTime={dateTime} className={styles.time}>
      {time}
    </time>
  );
  return (
    <li
      aria-current={current ? 'step' : undefined}
      {...rest}
      data-slot="timeline-event"
      data-tone={tone}
      data-current={current || undefined}
      data-pending={pending || undefined}
      data-live={arrived ? 'arrived' : undefined}
      data-reduced="fade"
      className={`${live.row} ${styles.item} ${className}`}
    >
      <div className={`${live.clip} ${styles.event}`}>
        {arrived && <span aria-hidden="true" data-reduced="fade" className={live.tint} />}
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
        {time &&
          (exactTime ? (
            <Tooltip label={exactTime}>
              <button type="button" className={styles.exact}>
                {clock}
              </button>
            </Tooltip>
          ) : (
            clock
          ))}
        {pending && !time && (
          <span aria-hidden="true" className={styles.time}>
            –
          </span>
        )}
      </div>
    </li>
  );
}

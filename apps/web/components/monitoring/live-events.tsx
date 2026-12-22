'use client';
import {
  CalendarClock,
  Check,
  CheckCheck,
  Eye,
  Flag,
  Inbox,
  MailX,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldBan,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { IconButton } from '../ds/button';
import { EmptyState } from '../ds/empty-state';
import { FilterChip } from '../ds/filter-chip';
import { hasLeft, useLiveRows } from '../ds/live-rows';
import live from '../ds/live-rows.module.css';
import { IconSwap } from '../ds/motion';
import { SkeletonText } from '../ds/skeleton';
import { actorText, type Actor } from './actor';
import { ReportCard } from './parts';
import styles from './live-events.module.css';

type MailEvent = {
  id: string;
  actor?: Actor | null;
  type: string;
  created_at: string;
  data: { email_id?: string; to?: string[]; subject?: string };
};
type Events = { data: MailEvent[] };

const names: Record<string, [string, LucideIcon, string?]> = {
  'email.queued': ['Accepted', Send],
  'email.scheduled': ['Scheduled', CalendarClock],
  'email.sent': ['Sent', Check],
  'email.delivered': ['Delivered', CheckCheck, 'sage'],
  'email.delivery_delayed': ['Trying again', RefreshCw, 'amber'],
  'email.bounced': ['Bounced', MailX, 'red'],
  'email.complained': ['Marked as spam', Flag, 'red'],
  'email.failed': ['Failed', TriangleAlert, 'red'],
  'email.suppressed': ['Suppressed', ShieldBan, 'red'],
  'email.opened': ['Opened', Eye],
  'email.clicked': ['Clicked', MousePointerClick],
  'email.received': ['Received', Inbox],
};
const problems =
  'email.bounced,email.complained,email.delivery_delayed,email.failed,email.suppressed';
const time = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const rowsOf = ({ data }: Events) => data;

function Rows({ events }: { events: Events }) {
  const { rows, drop } = useLiveRows(events, rowsOf);
  return (
    <ul className={styles.list} aria-label="Latest events">
      {rows.map(({ item, phase }) => {
        const [name, Icon, tone] = names[item.type] ?? [item.type, Send];
        const page = item.type === 'email.received' ? 'inbound' : 'emails';
        const person = item.data.to?.join(', ') || item.data.subject || '(No subject)';
        const by = item.actor?.type === 'system' ? undefined : actorText(item.actor);
        const at = new Date(item.created_at);
        const content = (
          <>
            {phase === 'arrived' && (
              <span aria-hidden="true" data-reduced="fade" className={live.tint} />
            )}
            <span className={styles.icon} data-tone={tone} aria-hidden="true">
              <Icon size={16} />
            </span>
            <span className={styles.words}>
              <strong>{name}</strong>
              <span title={item.data.subject}>
                {[person, by && `by ${by}`].filter(Boolean).join(' · ')}
              </span>
            </span>
            <time dateTime={item.created_at} title={at.toLocaleString()}>
              {time.format(at)}
            </time>
          </>
        );
        return (
          <li
            key={item.id}
            className={live.row}
            data-live={phase}
            data-reduced="fade"
            inert={phase === 'leaving'}
            onAnimationEnd={(event) => hasLeft(event) && drop(item.id)}
          >
            <div className={live.clip}>
              {item.data.email_id ? (
                <Link href={`/${page}/${item.data.email_id}`} className={styles.row}>
                  {content}
                </Link>
              ) : (
                <div className={styles.row}>{content}</div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function LiveEvents() {
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [paused, setPaused] = useState(false);
  const query = useApi<Events>(
    `platform/activity?limit=5&types=${onlyProblems ? problems : 'email.*'}`,
    paused ? undefined : 5000,
    true,
  );
  return (
    <ReportCard
      title="Events"
      query={query}
      skeleton={<SkeletonText lines={8} />}
      action={
        <>
          <StatusPill tone={paused ? 'neutral' : 'sage'} live={!paused}>
            {paused ? 'Paused' : 'Live'}
          </StatusPill>
          <IconButton
            size="xs"
            label={paused ? 'Resume live events' : 'Pause live events'}
            onClick={() => {
              setPaused(!paused);
              if (paused) void query.refetch();
            }}
          >
            <IconSwap active={paused} icon={<Pause size={14} />} activeIcon={<Play size={14} />} />
          </IconButton>
        </>
      }
    >
      {(events) => (
        <>
          <FilterChip selected={onlyProblems} onSelectedChange={setOnlyProblems}>
            Problems only
          </FilterChip>
          {events.data.length ? (
            <Rows key={String(onlyProblems)} events={events} />
          ) : (
            <EmptyState size="compact" title={onlyProblems ? 'No problems' : 'No events yet'}>
              {onlyProblems
                ? 'Bounces, delays and failures appear here.'
                : 'Events appear here as soon as an email moves.'}
            </EmptyState>
          )}
        </>
      )}
    </ReportCard>
  );
}

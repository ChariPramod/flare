'use client';
import { ChevronRight } from 'lucide-react';
import { date, duration } from '../lib/api';
import {
  exchangeResult,
  explain,
  isRefused,
  stepName,
  timelineItems,
  type SmtpExchange,
  type TimelineEntry,
  type TimelineItem,
} from '../lib/email-timeline';
import { EventTimeline, TimelineEvent, type TimelineEventProps } from './ds/event-timeline';
import { SectionCard } from './ds/page-layout';
import { TextLink } from './ds/text-link';
import { useArrivals } from './sending-list';
import { WithCode } from './sending-parts';
import styles from './sending.module.css';

const bad = [
  'email.bounced',
  'email.complained',
  'email.failed',
  'email.suppressed',
  'webhook.failed',
];
const good = ['email.delivered', 'email.opened', 'email.clicked', 'webhook.delivered'];
const itemName = (item: TimelineItem) =>
  'steps' in item
    ? `smtp/${item.at}/${item.server}`
    : `${item.type}/${item.at}/${item.recipient ?? ''}`;

function toneOf(entry: TimelineEntry): TimelineEventProps['tone'] {
  const status = entry.type === 'attempt.finished' ? entry.data?.status : undefined;
  if (good.includes(entry.type) || status === 'accepted') return 'sage';
  if (bad.includes(entry.type) || status === 'permanent_failure') return 'red';
  if (status || entry.type === 'email.delivery_delayed' || entry.type === 'email.held')
    return 'amber';
  return 'faint';
}

function Conversation({ exchange }: { exchange: SmtpExchange }) {
  return (
    <details className={styles.talk}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        Show the conversation with the server
      </summary>
      <div tabIndex={0} role="region" aria-label="Conversation with the server">
        <table>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Code</th>
              <th scope="col">Reply</th>
              <th scope="col" data-number="">
                Time
              </th>
            </tr>
          </thead>
          <tbody>
            {exchange.steps.map((step, index) => (
              <tr key={index} data-refused={isRefused(step) || undefined}>
                <td>{stepName(step.step)}</td>
                <td>{step.code ?? '—'}</td>
                <td>{step.reply ?? '—'}</td>
                <td data-number="">{step.ms === null ? '—' : duration(step.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ExchangeDetail({ exchange }: { exchange: SmtpExchange }) {
  const { ok } = exchangeResult(exchange);
  const refused = exchange.steps.find(isRefused) ?? exchange.steps.at(-1);
  return (
    <>
      <p>
        {[
          exchange.ip,
          exchange.tls ? `Encrypted with ${exchange.tls}` : 'Not encrypted',
          `${duration(exchange.duration)} in total`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {!ok && refused?.reply && (
        <p>
          {stepName(refused.step)}: <code className={styles.code}>{refused.reply}</code>
        </p>
      )}
      <Conversation exchange={exchange} />
    </>
  );
}

function EntryDetail({ entry }: { entry: TimelineEntry }) {
  const help = explain(entry);
  const { error, automated } = (entry.data ?? {}) as {
    error?: string | null;
    automated?: boolean;
  };
  return (
    <>
      {entry.recipient && <p>{entry.recipient}</p>}
      {error && !entry.summary.includes(error) && <p>{error}</p>}
      {automated && <p>Probably a mail app or a security scanner, not the recipient.</p>}
      {help && (
        <div className={styles.help}>
          <p>{help.meaning}</p>
          <p>
            <strong>What to do:</strong> {help.next}{' '}
            {help.href && <TextLink href={help.href}>{help.link}</TextLink>}
          </p>
        </div>
      )}
    </>
  );
}

const nameOf = ({ type, summary, data }: TimelineEntry) =>
  type === 'email.scheduled' && data?.scheduled_at
    ? `Scheduled for ${date(data.scheduled_at)}`
    : summary;

const day = (at: string) =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const clock = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export function EmailTimeline({ entries }: { entries: TimelineEntry[] }) {
  const items = timelineItems(entries);
  const arrived = useArrivals(entries, itemName);
  return (
    <SectionCard
      title="Timeline"
      description="Every step of this email, from your request to the recipient’s mailbox."
      role="region"
      aria-label="Timeline"
      data-tour="emails-timeline"
    >
      <EventTimeline className={styles.timeline}>
        {items.map((item, index) => {
          const previous = items[index - 1];
          const offset = Date.parse(item.at) - Date.parse(items[0]!.at);
          const newDay = !previous || day(previous.at) !== day(item.at);
          const exchange = 'steps' in item;
          return (
            <TimelineEvent
              key={index}
              name={exchange ? exchangeResult(item).title : <WithCode text={nameOf(item)} />}
              tone={exchange ? (exchangeResult(item).ok ? 'sage' : 'red') : toneOf(item)}
              arrived={arrived.has(itemName(item))}
              time={newDay ? `${day(item.at)}, ${clock(item.at)}` : clock(item.at)}
              dateTime={item.at}
              exactTime={
                offset > 0
                  ? `${day(item.at)}, ${clock(item.at)}, ${duration(offset)} after the start`
                  : undefined
              }
              detail={exchange ? <ExchangeDetail exchange={item} /> : <EntryDetail entry={item} />}
            />
          );
        })}
      </EventTimeline>
    </SectionCard>
  );
}

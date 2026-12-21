'use client';
import Link from 'next/link';
import { Circle, CircleCheck, CircleX, Server, TriangleAlert } from 'lucide-react';
import { duration } from '../lib/api';
import {
  exchangeResult,
  explain,
  isRefused,
  stepName,
  timelineItems,
  type SmtpExchange,
  type TimelineEntry,
} from '../lib/email-timeline';
import { WithCode } from './ui';
import styles from './platform.module.css';

const bad = [
  'email.bounced',
  'email.complained',
  'email.failed',
  'email.suppressed',
  'webhook.failed',
];
const good = ['email.delivered', 'email.opened', 'email.clicked', 'webhook.delivered'];

function Mark({ entry }: { entry: TimelineEntry }) {
  const status = entry.type === 'attempt.finished' ? entry.data?.status : undefined;
  if (good.includes(entry.type) || status === 'accepted')
    return <CircleCheck size={16} className={styles.good} aria-hidden="true" />;
  if (bad.includes(entry.type) || status === 'permanent_failure')
    return <CircleX size={16} className={styles.bad} aria-hidden="true" />;
  if (status || entry.type === 'email.delivery_delayed' || entry.type === 'email.held')
    return <TriangleAlert size={16} aria-hidden="true" />;
  return <Circle size={12} aria-hidden="true" />;
}

function Exchange({ exchange }: { exchange: SmtpExchange }) {
  const { ok, title } = exchangeResult(exchange);
  const refused = exchange.steps.find(isRefused) ?? exchange.steps.at(-1);
  return (
    <>
      <strong className="strong">{title}</strong>
      <p className={styles.note}>
        {[
          exchange.ip,
          exchange.tls ? `Encrypted with ${exchange.tls}` : 'Not encrypted',
          `${duration(exchange.duration)} in total`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {!ok && refused?.reply && (
        <p className={styles.note}>
          {stepName(refused.step)}: <code>{refused.reply}</code>
        </p>
      )}
      <details>
        <summary>Show the conversation with the server</summary>
        <div className={`table-scroll ${styles.table}`}>
          <table>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Code</th>
                <th scope="col">Reply</th>
                <th scope="col" className={styles.number}>
                  Time
                </th>
              </tr>
            </thead>
            <tbody>
              {exchange.steps.map((step, index) => (
                <tr key={index}>
                  <td>{stepName(step.step)}</td>
                  <td className={isRefused(step) ? styles.bad : undefined}>{step.code ?? '—'}</td>
                  <td className={styles.break}>{step.reply ?? '—'}</td>
                  <td className={styles.number}>{step.ms === null ? '—' : duration(step.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function Entry({ entry }: { entry: TimelineEntry }) {
  const help = explain(entry);
  const { error, automated } = (entry.data ?? {}) as {
    error?: string | null;
    automated?: boolean;
  };
  return (
    <>
      <strong className="strong">
        <WithCode text={entry.summary} />
      </strong>
      {entry.recipient && <p className={styles.note}>{entry.recipient}</p>}
      {error && !entry.summary.includes(error) && <p className={styles.note}>{error}</p>}
      {automated && (
        <p className={styles.note}>Probably a mail app or a security scanner, not the recipient.</p>
      )}
      {help && (
        <div className={styles.help}>
          <p>{help.meaning}</p>
          <p>
            <strong className="strong">What to do:</strong> {help.next}{' '}
            {help.href && (
              <Link className={styles.link} href={help.href}>
                {help.link}
              </Link>
            )}
          </p>
        </div>
      )}
    </>
  );
}

export function EmailTimeline({ entries }: { entries: TimelineEntry[] }) {
  const items = timelineItems(entries);
  const day = (at: string) =>
    new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return (
    <section className={`panel ${styles.wide}`} aria-labelledby="email-timeline">
      <div className={`panel-heading ${styles.heading}`}>
        <div>
          <h2 id="email-timeline">Timeline</h2>
          <p>Every step of this email, from your request to the recipient’s mailbox.</p>
        </div>
      </div>
      <ol className={styles.timeline}>
        {items.map((item, index) => {
          const previous = items[index - 1];
          const offset = Date.parse(item.at) - Date.parse(items[0]!.at);
          return (
            <li key={index}>
              <time dateTime={item.at}>
                {(!previous || day(previous.at) !== day(item.at)) && <small>{day(item.at)}</small>}
                {new Date(item.at).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
                {offset > 0 && <small>after {duration(offset)}</small>}
              </time>
              <span className={styles.mark}>
                {'steps' in item ? <Server size={16} aria-hidden="true" /> : <Mark entry={item} />}
              </span>
              <div className={styles.entry}>
                {'steps' in item ? <Exchange exchange={item} /> : <Entry entry={item} />}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

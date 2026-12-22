'use client';
import {
  CircleCheck,
  Flag,
  Gauge,
  MailX,
  Timer,
  TriangleAlert,
  Hourglass,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { when } from '../side-panel/sections/numbers';
import { alertName, openFor, type Alert, type Rule } from './alerts';
import styles from './alert-list.module.css';

const icons: Record<string, LucideIcon> = {
  bounce_rate: MailX,
  complaint_rate: Flag,
  delivery_latency: Timer,
  queue_depth: Hourglass,
  webhook_failures: Webhook,
  quota_usage: Gauge,
};
const urgent = ['bounce_rate', 'complaint_rate', 'webhook_failures'];

export function AlertList({
  label,
  alerts,
  rules,
}: {
  label: string;
  alerts: Alert[];
  rules?: Rule[];
}) {
  return (
    <ul className={styles.list} aria-label={label}>
      {alerts.map((alert) => {
        const closed = Boolean(alert.resolved_at);
        const Icon = closed
          ? CircleCheck
          : (icons[alert.kind] ?? (alert.kind.startsWith('webhook') ? Webhook : TriangleAlert));
        const at = alert.resolved_at ?? alert.created_at;
        const tone = closed
          ? 'sage'
          : urgent.includes(alert.kind) || alert.kind.startsWith('webhook')
            ? 'red'
            : 'amber';
        return (
          <li key={alert.id} className={styles.item}>
            <span className={styles.icon} data-tone={tone} aria-hidden="true">
              <Icon size={16} />
            </span>
            <span className={styles.words}>
              <strong>{alertName(alert, rules)}</strong>
              <span>
                {alert.message}
                {closed && ` Closed after ${openFor(alert)}.`}
              </span>
            </span>
            <time dateTime={at}>{when(at)}</time>
          </li>
        );
      })}
    </ul>
  );
}

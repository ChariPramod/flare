import { hrefOf } from '../../lib/connections';
import { emailsHref } from '../operations/links';
import type { Alert } from './alerts';
import { localDay } from './data';

export type AlertPlace = { label: string; href: string };

export function behindAlert(alert: Alert, now: Date): AlertPlace | null {
  const measured = (alert.details?.window_minutes ?? 0) * 60000;
  const range = {
    start: localDay(new Date(Date.parse(alert.created_at) - measured)),
    end: localDay(alert.resolved_at ? new Date(alert.resolved_at) : now),
  };
  switch (alert.kind) {
    case 'bounce_rate':
      return { label: 'Emails that bounced', href: emailsHref({ reached: 'bounced' }, range) };
    case 'complaint_rate':
      return {
        label: 'Emails marked as spam',
        href: emailsHref({ reached: 'complained' }, range),
      };
    case 'delivery_latency':
      return {
        label: 'Emails that were delayed',
        href: emailsHref({ reached: 'delivery_delayed' }, range),
      };
    case 'queue_depth':
      return { label: 'Emails still waiting', href: emailsHref({ status: 'queued' }) };
    case 'quota_usage':
      return { label: 'What uses the limit', href: emailsHref({ reached: 'sent' }, range) };
    case 'webhook_failures':
      return { label: 'Which webhooks fail', href: '/webhooks' };
    case 'webhook.disabled':
      return alert.resource_id
        ? { label: 'Open the webhook', href: hrefOf('webhook', { id: alert.resource_id }) }
        : null;
    default:
      return null;
  }
}

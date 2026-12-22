'use client';
import { LogPage } from './operations/log-view';
import { LogList } from './operations/logs';
import { DeliveryPage } from './operations/webhook-delivery';
import { WebhookList, WebhookPage } from './operations/webhooks';

export { MetricsPage } from './operations/metrics';

const delivery = 'delivery/';

export function WebhooksPage({ id, writable }: { id?: string; writable: boolean }) {
  if (!id) return <WebhookList writable={writable} />;
  if (id.startsWith(delivery))
    return <DeliveryPage id={id.slice(delivery.length)} writable={writable} />;
  return <WebhookPage key={id} id={id} writable={writable} />;
}

export function LogsPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? <LogPage key={id} id={id} writable={writable} /> : <LogList writable={writable} />;
}

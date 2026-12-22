'use client';

import { Bell, Gauge, Globe, MailX, MessagesSquare, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import type { HomeDomain } from '../lib/campaign-home';
import type { CampaignLine } from '../lib/campaign-root';
import { DataList, DataListItem } from './ds/data-list';
import { attention, type Need, type Needs } from './home-attention';
import styles from './home.module.css';
import { useQuiet, type Listed } from './side-panel/sections/data';

const icons: Record<Need['icon'], ReactNode> = {
  campaign: <Send aria-hidden="true" />,
  domain: <Globe aria-hidden="true" />,
  alert: <Bell aria-hidden="true" />,
  delivery: <Gauge aria-hidden="true" />,
  inbox: <MessagesSquare aria-hidden="true" />,
  failure: <MailX aria-hidden="true" />,
};
const most = 5;

export function useAttention() {
  const alerts = useQuiet<Listed<{ message: string }>>('platform/alerts?status=open&limit=50', 30);
  const delivery = useQuiet<NonNullable<Needs['delivery']>>(
    'platform/health/deliverability?days=1',
  );
  const inboxes = useQuiet<{ unread_total: number }>(
    'platform/inboxes?limit=1&include=unread_total',
    30,
  );
  const failures = useQuiet<Listed<unknown>>('dead-letters?page=1&limit=25');
  return {
    pending: [alerts, delivery, inboxes, failures].some((query) => query.isPending),
    found: {
      alerts: alerts.data,
      delivery: delivery.data,
      unread: inboxes.data?.unread_total,
      failures: failures.data,
    },
  };
}

export function Today({
  found,
  campaigns,
  domains,
  now,
}: {
  found: ReturnType<typeof useAttention>['found'];
  campaigns: CampaignLine[];
  domains?: HomeDomain[];
  now: Date;
}) {
  const needs = attention({ ...found, campaigns, domains }, now);
  if (!needs.length) return null;
  return (
    <DataList title="Today" count={needs.length} data-tour="home-today" className={styles.today}>
      {needs.slice(0, most).map(({ id, icon, urgent, title, detail, href }) => (
        <DataListItem
          key={id}
          href={href}
          title={title}
          detail={detail}
          leading={icons[icon]}
          data-urgent={urgent || undefined}
        />
      ))}
    </DataList>
  );
}

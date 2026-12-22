'use client';
import { date, duration, useApi } from '../../lib/api';
import { StatRow } from '../ds/page-layout';
import { StatTile } from '../ds/stat-tile';
import { Banner } from '../ds/banner';
import styles from './operations.module.css';
import { explainAttempt, type WebhookHealth } from './webhook-data';

export const useHealth = (id: string) =>
  useApi<WebhookHealth>(`platform/webhooks/${encodeURIComponent(id)}/health`, 10000);

export function FailingBanner({ id }: { id: string }) {
  const { data } = useHealth(id);
  if (!data?.failing_since || !data.last_error) return null;
  const { http_status_code: status, response } = data.last_error;
  return (
    <Banner tone="red" title={`Every event has failed since ${date(data.failing_since)}`}>
      <span className={styles.failing}>
        <span>
          {status ? `Your server answered ${status}. ` : ''}
          {explainAttempt(status)} After five days of this, Flare turns the endpoint off.
        </span>
        {response && <code>{response.slice(0, 300)}</code>}
      </span>
    </Banner>
  );
}

export function HealthTiles({ id }: { id: string }) {
  const { data } = useHealth(id);
  if (!data) return null;
  const at = (status: string) => `/webhooks/${encodeURIComponent(id)}?status=${status}`;
  return (
    <StatRow label="Health" data-tour="webhooks-health">
      <StatTile
        label="Answered well"
        value={data.success_rate ?? 0}
        decimals={1}
        unit="%"
        note={
          data.attempts
            ? `${data.attempts.toLocaleString()} attempts in 24 hours`
            : 'No attempt in 24 hours'
        }
        href={at('delivered')}
      />
      <StatTile
        label="Typical answer"
        value={data.latency_ms.p50 ?? 0}
        unit=" ms"
        note={
          data.latency_ms.p95 === null
            ? 'No answer in 24 hours'
            : `The slowest take ${duration(data.latency_ms.p95)}`
        }
      />
      <StatTile
        label="Waiting"
        value={data.waiting}
        note={data.waiting ? 'Flare tries them again on its own' : 'Nothing waits'}
        href={at('pending')}
      />
      <StatTile
        label="Failed for good"
        value={data.failed}
        note={data.last_error ? `Last error ${date(data.last_error.at)}` : 'No error so far'}
        href={at('failed')}
      />
    </StatRow>
  );
}

'use client';
import Link from 'next/link';
import { date, duration, useApi } from '../lib/api';
import { Badge, Button, ErrorBox, Loading } from './ui';
import { Block } from './operator-organization';
import { count } from './operator-types';
import styles from './operator.module.css';

type TransportState = 'working' | 'degraded' | 'failing' | 'idle' | 'missing' | 'unknown';
type Health = {
  checked_at: string;
  engine: { engine: string; renewed_at: string; active: boolean } | null;
  mail: {
    waiting: number;
    oldest_seconds: number;
    held: number;
    scheduled: number;
    in_progress: number;
    failed_last_hour: number;
  };
  webhooks: { waiting: number; pending: number; oldest_seconds: number };
  received: { waiting: number; oldest_seconds: number };
  transports: {
    id: string;
    kind: string | null;
    state: TransportState;
    accepted_last_hour: number;
    failed_last_hour: number;
    last_attempt_at: string | null;
    last_error: string | null;
    routes: string[];
  }[];
  alerts: {
    open: number;
    latest: {
      id: string;
      message: string;
      created_at: string;
      org_id: string;
      organization: string;
      environment: string;
    }[];
  };
};
const engines: Record<string, string> = { rust: 'Rust engine', typescript: 'TypeScript engine' };
const transportStates: Record<TransportState, [string, string]> = {
  working: ['Working', 'active'],
  degraded: ['Some failures', 'pending'],
  failing: ['Failing', 'failed'],
  idle: ['No mail in the last hour', 'inactive'],
  missing: ['Not configured', 'failed'],
  unknown: ['Configuration unavailable', 'failed'],
};
const oldest = (waiting: number, seconds: number) =>
  waiting ? `oldest ${duration(seconds * 1000)}` : 'nothing waiting';

export function OperatorHealth() {
  const query = useApi<Health>('operator/health', 10000);
  if (query.isPending) return <Loading />;
  const health = query.data;
  if (!health)
    return (
      <div className={styles.stack}>
        <ErrorBox error={query.error} />
        <Button onClick={() => void query.refetch()}>Retry</Button>
      </div>
    );
  const { engine, mail, webhooks, received } = health;
  const tiles: [string, string, string][] = [
    ['Mail waiting', count(mail.waiting), oldest(mail.waiting, mail.oldest_seconds)],
    ['Failed in the last hour', count(mail.failed_last_hour), 'emails'],
    ['Held', count(mail.held), 'by approval, limits or readiness'],
    ['Emails scheduled for later', count(mail.scheduled), `${count(mail.in_progress)} being sent now`],
    [
      'Webhooks waiting',
      count(webhooks.waiting),
      oldest(webhooks.waiting, webhooks.oldest_seconds),
    ],
    [
      'Received mail waiting',
      count(received.waiting),
      oldest(received.waiting, received.oldest_seconds),
    ],
    ['Open alerts', count(health.alerts.open), 'across organizations'],
  ];
  return (
    <div className={styles.stack}>
      <ErrorBox error={query.error} />
      <p className={`${styles.notice} ${engine?.active ? styles.neutral : ''}`} role="status">
        {engine?.active ? (
          <>
            <strong>{engines[engine.engine] ?? engine.engine}</strong> is doing email work. Last
            renewed {new Date(engine.renewed_at).toLocaleTimeString()}.
          </>
        ) : engine ? (
          <>
            <strong>No engine is doing email work.</strong> The{' '}
            {engines[engine.engine] ?? engine.engine} last renewed {date(engine.renewed_at)}.
          </>
        ) : (
          <strong>No engine has started yet.</strong>
        )}
      </p>
      <dl className={styles.tiles}>
        {tiles.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value}
              <small>{note}</small>
            </dd>
          </div>
        ))}
      </dl>
      <Block
        title="Transports"
        empty="No transport is configured."
        head={['Transport', 'State', 'Last hour', 'Last attempt', 'Active routes']}
        rows={health.transports.map((transport) => [
          <>
            <strong>{transport.id}</strong>
            <small className="muted block">{transport.kind ?? 'unknown'}</small>
          </>,
          <>
            <Badge tone={transportStates[transport.state][1]}>
              {transportStates[transport.state][0]}
            </Badge>
            {transport.last_error && <small className="muted block">{transport.last_error}</small>}
          </>,
          `${count(transport.accepted_last_hour)} accepted, ${count(transport.failed_last_hour)} failed`,
          date(transport.last_attempt_at),
          transport.routes.join(', ') || 'None',
        ])}
      />
      <Block
        title="Open alerts"
        empty="No open alerts."
        head={['Organization', 'Alert', 'Since']}
        rows={health.alerts.latest.map((alert) => [
          <>
            <Link className="strong" href={`/operator/organizations/${alert.org_id}`}>
              {alert.organization}
            </Link>
            <small className="muted block">{alert.environment}</small>
          </>,
          alert.message,
          date(alert.created_at),
        ])}
      />
      <p className="small muted">
        Checked {new Date(health.checked_at).toLocaleTimeString()}. Refreshes every 10 seconds.
      </p>
    </div>
  );
}

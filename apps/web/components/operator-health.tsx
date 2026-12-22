'use client';
import { duration, useApi } from '../lib/api';
import { StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, StatRow } from './ds/page-layout';
import { TextLink } from './ds/text-link';
import { Block, Tile, Waiting } from './operator-parts';
import { count } from './operator-types';
import { message, ProblemBanner, When } from './sending-parts';
import { clock } from './side-panel/sections/numbers';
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
const transportStates: Record<TransportState, [string, Tone]> = {
  working: ['Working', 'sage'],
  degraded: ['Some failures', 'amber'],
  failing: ['Failing', 'red'],
  idle: ['No mail in the last hour', 'neutral'],
  missing: ['Not configured', 'red'],
  unknown: ['Configuration unavailable', 'red'],
};
const oldest = (waiting: number, seconds: number) =>
  waiting ? `oldest ${duration(seconds * 1000)}` : 'nothing waiting';

export function OperatorHealth() {
  const query = useApi<Health>('operator/health', 10000);
  const health = query.data;
  return (
    <PageBody>
      <PageHeader
        title="Platform health"
        description={
          health
            ? `Checked at ${clock(new Date(health.checked_at))}. Refreshes every 10 seconds.`
            : 'The mail engine, its queues and its transports, right now.'
        }
      />
      {query.isPending ? (
        <Waiting label="Loading platform health" />
      ) : health ? (
        <>
          <ProblemBanner
            title="Refresh failed, showing the last results"
            error={query.error}
            busy={query.isFetching}
            onRetry={() => void query.refetch()}
          />
          <Details health={health} />
        </>
      ) : (
        <EmptyState
          kind="failure"
          picture={<EmptyPicture name="events" />}
          title="Platform health could not be loaded"
          action={
            <Button
              size="sm"
              variant="outline"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          }
        >
          {message(query.error)}
        </EmptyState>
      )}
    </PageBody>
  );
}

function Details({ health }: { health: Health }) {
  const { engine, mail, webhooks, received, transports, alerts } = health;
  const name = engine && (engines[engine.engine] ?? engine.engine);
  const running = engine && (
    <>
      <strong>{name}</strong> is doing email work. Last renewed at{' '}
      {clock(new Date(engine.renewed_at))}.
    </>
  );
  const troubled = transports.filter(({ state }) => state !== 'working' && state !== 'idle');
  const broken = troubled.some(({ state }) => state !== 'degraded');
  const issues = [
    ...troubled.map(
      ({ id, state, routes }) =>
        `Transport ${id}: ${transportStates[state][0].toLowerCase()}${routes.length ? `, used by ${routes.join(', ')}` : ''}.`,
    ),
    mail.failed_last_hour &&
      `${count(mail.failed_last_hour)} ${mail.failed_last_hour === 1 ? 'email' : 'emails'} failed in the last hour.`,
    alerts.open &&
      `${count(alerts.open)} open ${alerts.open === 1 ? 'alert' : 'alerts'} in client organizations.`,
  ].filter((issue) => typeof issue === 'string');
  return (
    <>
      {engine?.active && !issues.length && (
        <Banner tone="sage" title="Everything works">
          {running}
        </Banner>
      )}
      {!engine?.active && (
        <Banner
          tone="red"
          title={engine ? 'No engine is doing email work' : 'No engine has started yet'}
        >
          {engine ? (
            <>
              No mail leaves until one runs. The {name} last renewed <When at={engine.renewed_at} />
              .
            </>
          ) : (
            'No mail leaves until one runs.'
          )}
        </Banner>
      )}
      {issues.length > 0 && (
        <Banner
          tone={broken ? 'red' : 'amber'}
          title={`${count(issues.length)} ${issues.length === 1 ? 'thing needs' : 'things need'} attention`}
        >
          <ul className={styles.issues}>
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
          {engine?.active && running}
        </Banner>
      )}
      <StatRow label="Queues">
        <Tile
          label="Mail waiting"
          value={count(mail.waiting)}
          note={oldest(mail.waiting, mail.oldest_seconds)}
        />
        <Tile
          label="Failed in the last hour"
          value={count(mail.failed_last_hour)}
          note="emails"
          bad={mail.failed_last_hour > 0}
        />
        <Tile label="Held" value={count(mail.held)} note="by approval, limits or readiness" />
        <Tile
          label="Scheduled for later"
          value={count(mail.scheduled)}
          note={`${count(mail.in_progress)} being sent now`}
        />
      </StatRow>
      <StatRow label="Around the mail">
        <Tile
          label="Webhooks waiting"
          value={count(webhooks.waiting)}
          note={oldest(webhooks.waiting, webhooks.oldest_seconds)}
        />
        <Tile
          label="Received mail waiting"
          value={count(received.waiting)}
          note={oldest(received.waiting, received.oldest_seconds)}
        />
        <Tile
          label="Open alerts"
          value={count(alerts.open)}
          note="across organizations"
          bad={alerts.open > 0}
        />
      </StatRow>
      <Block
        title="Transports"
        empty="No transport is configured."
        lines={2}
        rows={transports}
        rowId={({ id }) => id}
        columns={[
          {
            id: 'id',
            header: 'Transport',
            cell: ({ id, kind }) => (
              <span className={styles.lines}>
                {id}
                <small>{kind ?? 'unknown'}</small>
              </span>
            ),
          },
          {
            id: 'state',
            header: 'State',
            width: 240,
            cell: ({ state, last_error }) => (
              <span className={styles.lines}>
                <StatusPill tone={transportStates[state][1]}>
                  {transportStates[state][0]}
                </StatusPill>
                {last_error && <small>{last_error}</small>}
              </span>
            ),
          },
          {
            id: 'accepted',
            header: 'Accepted, 1 hour',
            kind: 'number',
            width: 136,
            cell: ({ accepted_last_hour }) => count(accepted_last_hour),
          },
          {
            id: 'failed',
            header: 'Failed, 1 hour',
            kind: 'number',
            width: 128,
            cell: ({ failed_last_hour }) => (
              <span className={failed_last_hour ? styles.bad : undefined}>
                {count(failed_last_hour)}
              </span>
            ),
          },
          {
            id: 'last',
            header: 'Last attempt',
            width: 128,
            cell: ({ last_attempt_at }) => <When at={last_attempt_at} />,
          },
          {
            id: 'routes',
            header: 'Active routes',
            width: 220,
            cell: ({ routes }) => (
              <span className={styles.lines}>{routes.join(', ') || 'None'}</span>
            ),
          },
        ]}
      />
      <Block
        title="Open alerts"
        empty="No open alerts."
        lines={2}
        rows={alerts.latest}
        rowId={({ id }) => id}
        columns={[
          {
            id: 'organization',
            header: 'Organization',
            cell: ({ org_id, organization, environment }) => (
              <span className={styles.lines}>
                <TextLink href={`/operator/organizations/${org_id}`}>{organization}</TextLink>
                <small>{environment}</small>
              </span>
            ),
          },
          {
            id: 'message',
            header: 'Alert',
            width: 520,
            cell: ({ message: words }) => <span className={styles.lines}>{words}</span>,
          },
          {
            id: 'since',
            header: 'Since',
            width: 136,
            cell: ({ created_at }) => <When at={created_at} />,
          },
        ]}
      />
    </>
  );
}

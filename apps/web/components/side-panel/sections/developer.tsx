'use client';
import { HeatGrid, HeatLegend, Axis, ProgressRing } from './charts';
import { useLastWeek, useQuiet, type ApiKey, type Listed, type Webhook } from './data';
import { ago, level, plural, weekGrid, whole } from './numbers';
import { Dot, QuerySection, Row, Rows, State } from './parts';
import { Tally } from './sending';
import type { SectionProps } from './types';
import styles from './sections.module.css';

export function MonitoringSection() {
  const { data } = useLastWeek();
  if (!data) return null;
  const grid = weekGrid(data.data, new Date());
  const top = Math.max(...grid.flat().map((cell) => cell.value));
  return (
    <div className={styles.cards}>
      <div className={styles.card} role="group" aria-label="Emails sent in the last 7 days">
        <div className={styles.line}>
          <State tone="sage">Live</State>
          <span className={styles.cardLabel}>Last 7 days</span>
        </div>
        <div className={styles.line}>
          <span className={styles.stat}>{whole(data.totals.sent)}</span>
          <span className={styles.small}>emails sent</span>
        </div>
        <HeatGrid
          summary={`${plural(data.totals.sent, 'email')} sent in the last 7 days, by day and hour`}
          rows={grid.map((row) =>
            row.map(({ at, value }) => ({
              level: level(value, top),
              title: `${at.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} · ${plural(value, 'email')}`,
            })),
          )}
        />
        <Axis labels={['00', '06', '12', '18', '23']} />
        <div className={`${styles.line} ${styles.scale}`}>
          <span>Local time</span>
          <HeatLegend />
        </div>
      </div>
    </div>
  );
}

const classes = [
  [2, '2xx', 'sage'],
  [3, '3xx', 'faint'],
  [4, '4xx', 'amber'],
  [5, '5xx', 'red'],
] as const;
type Requests = { total: number; classes: { status_class: number; count: number }[] };
export function LogsSection() {
  const query = useQuiet<Requests>('logs/summary');
  return (
    <QuerySection
      query={query}
      label="By status"
      empty="No requests in 24 hours"
      isEmpty={({ total }) => !total}
      note={() => '24h'}
    >
      {({ total, classes: counts }) => (
        <Tally
          total={`${plural(total, 'request')} in 24 hours`}
          rows={classes
            .map(([status, label, tone]) => ({
              label,
              tone,
              value: counts.find((row) => row.status_class === status)?.count ?? 0,
              href: `/logs?status_class=${status}`,
            }))
            .filter((row) => row.value || row.label !== '3xx')}
        />
      )}
    </QuerySection>
  );
}

export function KeysSection({ writable }: SectionProps) {
  const query = useQuiet<ApiKey[]>(writable ? 'api-keys' : undefined);
  if (!writable) return null;
  const active = (query.data ?? [])
    .filter((key) => !key.revoked_at)
    .toSorted((a, b) =>
      (b.last_used_at ?? b.created_at).localeCompare(a.last_used_at ?? a.created_at),
    );
  return (
    <QuerySection
      query={query}
      label="Recent keys"
      empty="No API keys yet"
      isEmpty={() => !active.length}
    >
      {() => (
        <Rows>
          {active.slice(0, 4).map((key) => (
            <Row
              key={key.id}
              title={key.name}
              detail={<span className={styles.mono}>{key.prefix}…</span>}
              trailing={key.last_used_at ? ago(key.last_used_at) : 'never'}
            />
          ))}
        </Rows>
      )}
    </QuerySection>
  );
}

export function WebhooksSection() {
  const query = useQuiet<Webhook[]>('webhooks', 30);
  return (
    <QuerySection
      query={query}
      label="Endpoints"
      empty="No endpoints yet"
      isEmpty={(rows) => !rows.length}
      note={() => '24h'}
    >
      {(rows) => (
        <Rows>
          {rows.slice(0, 5).map((endpoint) => (
            <EndpointRow key={endpoint.id} endpoint={endpoint} />
          ))}
        </Rows>
      )}
    </QuerySection>
  );
}

function EndpointRow({ endpoint }: { endpoint: Webhook }) {
  const { data } = useQuiet<{ success_rate: number | null }>(
    endpoint.enabled ? `platform/webhooks/${endpoint.id}/health` : undefined,
  );
  const rate = data?.success_rate;
  const tone = rate == null || rate >= 99 ? 'sage' : rate >= 50 ? 'amber' : 'red';
  const text = !endpoint.enabled ? 'off' : rate == null ? 'idle' : `${rate.toFixed(1)}%`;
  return (
    <Row
      leading={
        <ProgressRing value={(rate ?? 0) / 100} tone={tone} label={`Success rate: ${text}`} />
      }
      title={endpoint.name}
      detail={URL.canParse(endpoint.url) ? new URL(endpoint.url).host : endpoint.url}
      trailing={text}
    />
  );
}

type Run = { id: string; workflow_id: string; status: string; created_at: string };
const sentence = (status: string) =>
  status.charAt(0).toUpperCase() + status.slice(1).replaceAll('_', ' ');
const runTone = (status: string) =>
  ['failed', 'ambiguous'].includes(status)
    ? 'red'
    : ['queued', 'running', 'pending'].includes(status)
      ? 'amber'
      : 'sage';
export function RunsSection() {
  const query = useQuiet<Listed<Run>>('activity?limit=5', 30);
  return (
    <QuerySection
      query={query}
      label="Recent runs"
      empty="No runs yet"
      isEmpty={({ data }) => !data.length}
    >
      {({ data }) => (
        <>
          <Rows>
            {data.slice(0, 4).map((run) => (
              <Row
                key={run.id}
                href={`/activity/${run.id}`}
                leading={<Dot tone={runTone(run.status)} />}
                title={run.workflow_id}
                detail={sentence(run.status)}
                trailing={ago(run.created_at)}
              />
            ))}
          </Rows>
        </>
      )}
    </QuerySection>
  );
}

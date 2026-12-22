'use client';
import {
  CircleAlert,
  CircleCheck,
  CircleDot,
  Globe,
  KeyRound,
  LoaderCircle,
  Mail,
  Send,
  Settings,
  TriangleAlert,
  Users,
  Webhook as WebhookIcon,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { hrefOf } from '../../../lib/connections';
import { ActivityFeed } from '../../ds/activity-feed';
import { Badge, StatusPill } from '../../ds/badge';
import { Card } from '../../ds/card';
import { HeatGrid } from '../../ds/chart';
import { RingProgressCard, ProgressRing } from '../../ds/progress-ring';
import { byDay, happened, unusedKeys, type AuditRow } from './activity';
import { useLastWeek, useQuiet, type ApiKey, type Listed, type Webhook } from './data';
import { ago, clock, plural, weekGrid, whole } from './numbers';
import { AddLink, QuerySection, Row, Rows, Section } from './parts';
import { Tally } from './sending';
import type { SectionProps } from './types';
import styles from './sections.module.css';

const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const ticks = [0, 6, 12, 18, 23].map((column) => ({ column, text: hours[column]! }));

function Pulse() {
  const { data } = useLastWeek();
  if (!data) return null;
  const grid = weekGrid(data.data, new Date());
  return (
    <Card className={styles.pulse}>
      <HeatGrid
        size="sm"
        name="Last 7 days"
        value={whole(data.totals.sent)}
        summary="sent"
        aside={
          <StatusPill tone="sage" live>
            Live
          </StatusPill>
        }
        empty="No emails sent this week"
        unit="Sent"
        corner="Day"
        rows={grid.map((row) => row[0]!.at.toLocaleDateString(undefined, { weekday: 'short' }))}
        columns={hours}
        ticks={ticks}
        title={(row, column) =>
          grid[row]![column]!.at.toLocaleString(undefined, {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          })
        }
        values={grid.map((row) => row.map((cell) => cell.value))}
      />
    </Card>
  );
}

const eventIcons: Record<string, LucideIcon> = {
  domain: Globe,
  api_key: KeyRound,
  webhook: WebhookIcon,
  automation: Workflow,
  workflow: Workflow,
  broadcast: Send,
  email: Mail,
  team: Users,
  contact: Users,
  alert: TriangleAlert,
  settings: Settings,
};

export function MonitoringSection() {
  const { data } = useQuiet<AuditRow[]>('audit-logs', 30);
  const days = happened(data ?? [], new Date(), 7);
  return (
    <>
      <Pulse />
      {days.length > 0 && (
        <ActivityFeed
          groups={days.map(({ label, items }) => ({
            label,
            items: items.map(({ kind, text, times, ...item }) => {
              const Icon = eventIcons[kind] ?? CircleDot;
              return {
                ...item,
                icon: <Icon />,
                text: (
                  <span className={styles.event} title={text}>
                    <span>{text}</span>
                    {times > 1 && <span className={styles.times}>×{times}</span>}
                  </span>
                ),
              };
            }),
          }))}
        />
      )}
    </>
  );
}

const classes = [
  [2, '2xx', 'Success', 'sage'],
  [3, '3xx', 'Redirect', 'faint'],
  [4, '4xx', 'Client error', 'amber'],
  [5, '5xx', 'Server error', 'red'],
] as const;
type Requests = { total: number; classes: { status_class: number; count: number }[] };
type Request = { id: string; path: string; status: number; created_at: string };

function LatestErrors({ id }: { id?: string }) {
  const client = useQuiet<Listed<Request>>('logs?limit=5&source=key&status_class=4', 30);
  const server = useQuiet<Listed<Request>>('logs?limit=5&source=key&status_class=5', 30);
  const rows = [...(server.data?.data ?? []), ...(client.data?.data ?? [])]
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 5);
  if (!rows.length) return null;
  return (
    <Section label="Latest errors">
      <Rows>
        {rows.map((row) => (
          <Row
            key={row.id}
            href={`/logs/${row.id}`}
            selected={row.id === id}
            leading={<Badge tone={row.status >= 500 ? 'red' : 'amber'}>{row.status}</Badge>}
            title={row.path.replace(/^\/v1/, '')}
            mono
            trailing={clock(new Date(row.created_at))}
          />
        ))}
      </Rows>
    </Section>
  );
}

export function LogsSection({ id }: SectionProps) {
  const query = useQuiet<Requests>('logs/summary?source=key');
  return (
    <>
      <QuerySection
        query={query}
        label="Your code"
        empty="No request from your code in 24 hours"
        isEmpty={({ total }) => !total}
        note={() => '24 hours'}
      >
        {({ total, classes: counts }) => (
          <Tally
            total={`${plural(total, 'request')} in 24 hours`}
            rows={classes
              .map(([status, code, label, tone]) => ({
                label,
                code,
                tone,
                value: counts.find((row) => row.status_class === status)?.count ?? 0,
                href: `/logs?status_class=${status}`,
              }))
              .filter((row) => row.value || row.code !== '3xx')}
          />
        )}
      </QuerySection>
      <LatestErrors id={id} />
    </>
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
  const unused = unusedKeys(active, Date.now());
  return (
    <>
      <QuerySection
        query={query}
        label="Last used"
        empty="No API keys yet"
        isEmpty={() => !active.length}
        action={<AddLink label="New API key" href="/api-keys?create=1" />}
      >
        {() => (
          <Rows>
            {active.slice(0, 5).map((key) => (
              <Row
                key={key.id}
                href={hrefOf('api-key', { id: key.id })}
                leading={
                  <span className={styles.tile}>
                    <KeyRound size={14} strokeWidth={1.6} />
                  </span>
                }
                title={key.name}
                detail={<span className={styles.mono}>{key.prefix}…</span>}
                trailing={key.last_used_at ? ago(key.last_used_at) : 'never'}
              />
            ))}
          </Rows>
        )}
      </QuerySection>
      {unused > 0 && (
        <p className={styles.warning}>
          <TriangleAlert size={16} strokeWidth={1.6} aria-hidden="true" />
          {plural(unused, 'key')} unused for 90 days
        </p>
      )}
    </>
  );
}

type Health = { success_rate: number | null; attempts: number; waiting: number };
const useHealth = (endpoint?: Webhook) =>
  useQuiet<Health>(endpoint?.enabled ? `platform/webhooks/${endpoint.id}/health` : undefined).data;
const rateTone = (rate: number) => (rate >= 99 ? 'sage' : rate >= 50 ? 'amber' : 'red');
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);

function MainEndpoint({ endpoint }: { endpoint?: Webhook }) {
  const data = useHealth(endpoint);
  if (!endpoint || !data || data.success_rate === null) return null;
  const arrived = Math.round((data.attempts * data.success_rate) / 100);
  return (
    <RingProgressCard
      value={data.success_rate}
      tone={rateTone(data.success_rate)}
      title={endpoint.name}
      detail={`${whole(arrived)} of ${whole(data.attempts)} in 24 hours`}
    />
  );
}

type Delivery = { id: string; type: string; status: string; attempts: number };
function Retrying() {
  const { data } = useQuiet<Listed<Delivery>>('webhook-deliveries?limit=25&page=1', 30);
  const rows = (data?.data ?? []).filter((row) => row.status === 'pending' && row.attempts > 0);
  if (!rows.length) return null;
  return (
    <Section label="Retrying" note={rows.length}>
      <Rows>
        {rows.slice(0, 4).map((row) => (
          <Row
            key={row.id}
            href={`/webhooks/delivery/${row.id}`}
            leading={<LoaderCircle />}
            title={row.type}
            mono
            trailing={`try ${row.attempts + 1}`}
          />
        ))}
      </Rows>
    </Section>
  );
}

export function WebhooksSection({ id }: SectionProps) {
  const query = useQuiet<Webhook[]>('webhooks', 30);
  return (
    <>
      <MainEndpoint endpoint={query.data?.find((endpoint) => endpoint.enabled)} />
      <QuerySection
        query={query}
        label="Endpoints"
        empty="No endpoints yet"
        isEmpty={(rows) => !rows.length}
        note={() => '24 hours'}
      >
        {(rows) => (
          <Rows>
            {rows.slice(0, 5).map((endpoint) => (
              <EndpointRow key={endpoint.id} endpoint={endpoint} id={id} />
            ))}
          </Rows>
        )}
      </QuerySection>
      <Retrying />
    </>
  );
}

function EndpointRow({ endpoint, id }: { endpoint: Webhook; id?: string }) {
  const data = useHealth(endpoint);
  const rate = data?.success_rate;
  const text = !endpoint.enabled
    ? 'off'
    : !data
      ? ''
      : rate == null
        ? 'idle'
        : `${rate.toFixed(1)}%`;
  return (
    <Row
      href={hrefOf('webhook', { id: endpoint.id })}
      selected={endpoint.id === id}
      leading={
        <ProgressRing
          size="sm"
          value={rate ?? 0}
          tone={rate == null ? 'sage' : rateTone(rate)}
          label={`Success rate: ${text || 'loading'}`}
        />
      }
      title={endpoint.name}
      detail={hostOf(endpoint.url)}
      trailing={<span className={rate == null ? undefined : styles.strong}>{text}</span>}
    />
  );
}

type Run = { id: string; workflow_id: string; status: string; created_at: string };
const words = (status: string) =>
  status.charAt(0).toUpperCase() + status.slice(1).replaceAll('_', ' ');
function RunIcon({ status }: { status: string }) {
  if (['failed', 'ambiguous'].includes(status)) return <CircleAlert className={styles.bad} />;
  if (['queued', 'running', 'pending'].includes(status))
    return <LoaderCircle className={styles.busy} />;
  return <CircleCheck className={styles.good} />;
}
export function RunsSection() {
  const query = useQuiet<Listed<Run>>('activity?limit=5', 30);
  if (query.data === undefined || !query.data.data.length)
    return (
      <QuerySection query={query} label="Runs" empty="No runs yet" isEmpty={() => true}>
        {() => null}
      </QuerySection>
    );
  return byDay(query.data.data, new Date()).map(({ label, items }) => (
    <Section key={label} label={label}>
      <Rows>
        {items.map((run) => (
          <Row
            key={run.id}
            href={`/activity/${run.id}`}
            leading={<RunIcon status={run.status} />}
            title={run.workflow_id}
            detail={words(run.status)}
            trailing={clock(new Date(run.created_at))}
          />
        ))}
      </Rows>
    </Section>
  ));
}

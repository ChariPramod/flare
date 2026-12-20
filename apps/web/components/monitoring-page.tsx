'use client';
import type { ReactNode } from 'react';
import { startTransition, useOptimistic, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { UseQueryResult } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { date, duration, isMissing, useApi } from '../lib/api';
import { Badge, Button, Empty, EngineMissing, ErrorBox, Loading, PageHeader, WithCode } from './ui';
import styles from './platform.module.css';

type Totals = Record<string, number>;
type Series = { totals: Totals; data: ({ period: string } & Totals)[] };
type Latency = {
  totals: { recipients: number; p50_ms: number | null; p95_ms: number | null } | null;
  data: { provider: string; recipients: number; p50_ms: number; p95_ms: number }[];
};
type Bounces = {
  totals: { bounced: number };
  data: {
    type: string;
    code: string | null;
    meaning: string;
    message: string | null;
    providers: string[];
    count: number;
    share: number;
  }[];
};
type Links = { data: { link: string; clicked: number; unique_clicked: number }[] };
type Verdict = {
  status: 'healthy' | 'watch' | 'act';
  summary: string;
  next_steps: string[];
  sent: number;
  bounce_rate: number;
  complaint_rate: number;
};
type Deliverability = {
  status: Verdict['status'];
  summary: string;
  domains: (Verdict & {
    domain_id: string;
    domain_name: string;
    providers: (Verdict & { provider: string })[];
  })[];
};
type Allowance = { sent: number; received: number; limit: number; resets_at: string };
type Usage = {
  emails: { daily: Allowance; monthly: Allowance; per_minute_limit: number; sending_state: string };
  contacts: { used: number };
  domains: { used: number };
  automation_runs: { used: number };
  rate_limit: { limit: number };
};
type ActivityEvent = {
  id: string;
  type: string;
  created_at: string;
  data: { email_id?: string; to?: string[]; subject?: string };
};

const count = (value: number) => value.toLocaleString();
const percent = (value: number) =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
const metrics: { key: string; label: string; note: (totals: Totals) => string; bad?: boolean }[] = [
  { key: 'sent', label: 'Sent', note: (t) => `of ${count(t.received!)} accepted by Flare` },
  { key: 'delivered', label: 'Delivered', note: (t) => `${percent(t.delivery_rate!)} of sent` },
  { key: 'delivery_delayed', label: 'Delayed', note: () => 'needed another try' },
  {
    key: 'bounced',
    label: 'Bounced',
    note: (t) => `${percent(t.bounce_rate!)} of sent`,
    bad: true,
  },
  {
    key: 'failed',
    label: 'Failed',
    note: (t) => `and ${count(t.suppressed!)} suppressed`,
    bad: true,
  },
  {
    key: 'complained',
    label: 'Marked as spam',
    note: (t) => `${percent(t.complaint_rate!)} of delivered`,
    bad: true,
  },
  {
    key: 'unique_opened',
    label: 'Opened',
    note: (t) => `${percent(t.open_rate!)} of delivered`,
  },
  {
    key: 'unique_clicked',
    label: 'Clicked',
    note: (t) => `${percent(t.click_rate!)} of delivered`,
  },
];
const periods = [
  ['1', 'Last 24 hours'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
];
const verdicts = {
  act: ['Act', 'failed'],
  watch: ['Watch', 'pending'],
  healthy: ['Healthy', 'verified'],
} as const;
const severity = Object.keys(verdicts);
const eventNames: Record<string, [string, string?]> = {
  'email.queued': ['Accepted'],
  'email.scheduled': ['Scheduled'],
  'email.sent': ['Sent', 'accepted'],
  'email.delivered': ['Delivered', 'delivered'],
  'email.delivery_delayed': ['Delayed', 'pending'],
  'email.bounced': ['Bounced', 'bounced'],
  'email.complained': ['Marked as spam', 'complained'],
  'email.failed': ['Failed', 'failed'],
  'email.suppressed': ['Suppressed', 'failed'],
  'email.opened': ['Opened'],
  'email.clicked': ['Clicked'],
  'email.received': ['Received'],
};
const problems =
  'email.bounced,email.complained,email.delivery_delayed,email.failed,email.suppressed';

function reportRange(days: string) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (days === '1') {
    const start = new Date(Date.now() - 23 * 3600000);
    start.setMinutes(0, 0, 0);
    return { start_date: start.toISOString(), granularity: 'hourly', timezone };
  }
  const start = new Date();
  start.setDate(start.getDate() - Number(days) + 1);
  return { start_date: start.toLocaleDateString('sv-SE'), granularity: 'daily', timezone };
}
const periodName = (period: string) =>
  period.length > 10
    ? new Date(period).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : new Date(period).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });

function Report<T>({
  title,
  description,
  query,
  action,
  children,
}: {
  title: string;
  description: string;
  query: UseQueryResult<T>;
  action?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  return (
    <section className="panel" aria-label={title} aria-busy={query.isPlaceholderData || undefined}>
      <div className={`panel-heading ${styles.heading}`}>
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        {action}
      </div>
      {query.error && (
        <>
          <ErrorBox error={query.error} />
          <Button
            className="compact"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        </>
      )}
      {query.isPending ? <Loading /> : query.data && children(query.data)}
    </section>
  );
}

function VolumeChart({ data, metric }: { data: Series['data']; metric: (typeof metrics)[number] }) {
  return (
    <>
      <div className="metrics-chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ left: -12, right: 4 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="period"
              tickFormatter={periodName}
              tick={{ fontSize: 12, fill: 'var(--muted)' }}
              tickLine={false}
              axisLine={{ stroke: 'var(--border)' }}
              minTickGap={24}
            />
            <YAxis
              allowDecimals={false}
              tickFormatter={count}
              tick={{ fontSize: 12, fill: 'var(--muted)' }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              cursor={{ fill: 'var(--hover)' }}
              labelFormatter={(value) => periodName(String(value))}
              contentStyle={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 3,
              }}
              labelStyle={{ color: 'var(--muted)' }}
              itemStyle={{ color: 'var(--text)' }}
            />
            <Bar
              isAnimationActive={false}
              dataKey={metric.key}
              name={metric.label}
              fill={metric.bad ? 'var(--danger)' : 'var(--accent)'}
              maxBarSize={24}
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className={styles.numbers}>
        <summary>Show the numbers</summary>
        <div className={styles.table} tabIndex={0} role="group" aria-label="Numbers per period">
          <table>
            <thead>
              <tr>
                <th scope="col">Period</th>
                {metrics.map((item) => (
                  <th scope="col" className={styles.number} key={item.key}>
                    {item.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.period}>
                  <td>{periodName(row.period)}</td>
                  {metrics.map((item) => (
                    <td className={styles.number} key={item.key}>
                      {count(row[item.key]!)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function DomainVerdict({ domain }: { domain: Deliverability['domains'][number] }) {
  const [label, tone] = verdicts[domain.status];
  return (
    <li>
      <div className={styles.row}>
        <Link className="strong" href={`/domains/${domain.domain_id}`}>
          {domain.domain_name}
        </Link>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <p className={styles.note}>{domain.summary}</p>
      {domain.next_steps.length > 0 && (
        <ul className={styles.steps} aria-label={`Next steps for ${domain.domain_name}`}>
          {domain.next_steps.map((step) => (
            <li key={step}>
              {step
                .replace('GET /metrics/bounces', 'the bounce reasons on this page')
                .replace('by GET /domains/{id}', 'on the domain’s page')}
            </li>
          ))}
        </ul>
      )}
      {domain.providers.length > 0 && (
        <details className={styles.numbers}>
          <summary>By mailbox provider</summary>
          <div className={styles.table}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Provider</th>
                  <th scope="col" className={styles.number}>
                    Sent
                  </th>
                  <th scope="col" className={styles.number}>
                    Bounced
                  </th>
                  <th scope="col" className={styles.number}>
                    Spam
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {domain.providers.map((row) => (
                  <tr key={row.provider}>
                    <td>{row.provider}</td>
                    <td className={styles.number}>{count(row.sent)}</td>
                    <td className={styles.number}>{percent(row.bounce_rate)}</td>
                    <td className={styles.number}>{percent(row.complaint_rate)}</td>
                    <td>{verdicts[row.status][0]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </li>
  );
}

function LiveActivity() {
  const [types, setTypes] = useState('email.*');
  const query = useApi<{ data: ActivityEvent[] }>(
    `platform/activity?limit=8&types=${types}`,
    5000,
    true,
  );
  return (
    <Report
      title="Live activity"
      description="The latest events in this environment, updated every few seconds."
      query={query}
      action={
        <select
          aria-label="Activity type"
          className={styles.compactSelect}
          value={types}
          onChange={(event) => setTypes(event.target.value)}
        >
          <option value="email.*">All emails</option>
          <option value={problems}>Problems only</option>
        </select>
      }
    >
      {({ data }) =>
        data.length ? (
          <ul className={styles.list}>
            {data.map((event) => {
              const [label, tone = 'neutral'] = eventNames[event.type] ?? [event.type];
              const page = event.type === 'email.received' ? 'inbound' : 'emails';
              return (
                <li key={event.id}>
                  <div className={styles.row}>
                    <Link className="strong" href={`/${page}/${event.data.email_id}`}>
                      {event.data.subject || '(No subject)'}
                    </Link>
                    <Badge tone={tone}>{label}</Badge>
                  </div>
                  <p className={styles.note}>
                    {date(event.created_at)}
                    {event.data.to?.length ? ` · ${event.data.to.join(', ')}` : ''}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty title="No events yet">Events appear here as soon as an email moves.</Empty>
        )
      }
    </Report>
  );
}

function Meter({
  label,
  allowance,
  reset,
}: {
  label: string;
  allowance: Allowance;
  reset: string;
}) {
  const share = allowance.limit ? Math.min(100, (allowance.sent / allowance.limit) * 100) : 0;
  return (
    <div>
      <div className={styles.row}>
        <strong className="strong">{label}</strong>
        <span>
          {count(allowance.sent)} of {count(allowance.limit)}
        </span>
      </div>
      <div
        className={styles.meter}
        data-full={share >= 90}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={allowance.limit}
        aria-valuenow={Math.min(allowance.sent, allowance.limit)}
        aria-valuetext={`${count(allowance.sent)} of ${count(allowance.limit)} recipients`}
      >
        <span style={{ width: `${share}%` }} />
      </div>
      <p className={styles.note}>
        {allowance.sent > 0 && `${reset} ${date(allowance.resets_at)}. `}
        {count(allowance.received)} received.
      </p>
    </div>
  );
}

export function MonitoringPage() {
  const [params, setParams] = useOptimistic<URLSearchParams>(useSearchParams());
  const days = periods.find(([value]) => value === params.get('days'))?.[0] ?? '7';
  const domainId = params.get('domain_id') ?? '';
  const sandbox = params.get('include_sandbox') === 'true';
  const metric = metrics.find((item) => item.key === params.get('metric')) ?? metrics[0]!;
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    startTransition(() => {
      setParams(next);
      window.history.replaceState(null, '', `?${next}`);
    });
  };
  const scope = new URLSearchParams({
    ...reportRange(days),
    ...(domainId && { domain_id: domainId }),
    ...(sandbox && { include_sandbox: 'true' }),
  });
  const volume = useApi<Series>(`platform/metrics/timeseries?${scope}`, 30000, true);
  const latency = useApi<Latency>(`platform/metrics/latency?${scope}`, 60000, true);
  const bounces = useApi<Bounces>(`platform/metrics/bounces?${scope}`, 60000, true);
  const links = useApi<Links>(`platform/metrics/links?limit=10&${scope}`, 60000, true);
  const health = useApi<Deliverability>(`platform/health/deliverability?days=${days}`, 60000, true);
  const usage = useApi<Usage>('platform/usage', 60000);
  const alerts = useApi<{ data: { id: string; message: string }[] }>(
    'platform/alerts?status=open&limit=10',
    60000,
  );
  const domains = useApi<{ id: string; name: string }[]>('domains');
  const header = (
    <PageHeader
      title="Monitoring"
      description="See what happens to your email, from your request to the recipient’s mailbox."
    />
  );
  if (isMissing(volume.error))
    return (
      <>
        {header}
        <EngineMissing />
      </>
    );
  const totals = volume.data?.totals;
  const reports = health.data?.domains
    .filter((domain) => !domainId || domain.domain_id === domainId)
    .sort((a, b) => severity.indexOf(a.status) - severity.indexOf(b.status));
  return (
    <>
      {header}
      <div className={styles.stack}>
        <div className={styles.filters}>
          <select
            aria-label="Period"
            value={days}
            onChange={(event) => change('days', event.target.value)}
          >
            {periods.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Domain"
            value={domainId}
            onChange={(event) => change('domain_id', event.target.value)}
          >
            <option value="">All domains</option>
            {domains.data?.map((domain) => (
              <option key={domain.id} value={domain.id}>
                {domain.name}
              </option>
            ))}
          </select>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={sandbox}
              onChange={(event) => change('include_sandbox', event.target.checked ? 'true' : '')}
            />
            Include test emails
          </label>
        </div>
        {alerts.data && alerts.data.data.length > 0 && (
          <div className={`error-box ${styles.banner}`} role="status">
            <strong>
              {alerts.data.data.length === 1
                ? '1 open alert'
                : `${alerts.data.data.length} open alerts`}
            </strong>
            {': '}
            {alerts.data.data[0]!.message}{' '}
            <Link className={styles.link} href="/alerts">
              Open alerts
            </Link>
          </div>
        )}
        {totals && (
          <div className={styles.tiles} role="group" aria-label="Totals">
            {metrics.map((item) => (
              <button
                key={item.key}
                type="button"
                className={styles.tile}
                aria-pressed={item === metric}
                onClick={() => change('metric', item.key)}
              >
                <span>{item.label}</span>
                <strong>{count(totals[item.key]!)}</strong>
                <small>{item.note(totals)}</small>
              </button>
            ))}
          </div>
        )}
        <Report
          title={`${metric.label} ${days === '1' ? 'per hour' : 'per day'}`}
          description="Counted per recipient, at the time the email was created. Choose a number above to chart it."
          query={volume}
        >
          {({ totals, data }) =>
            totals.received ? (
              <VolumeChart data={data} metric={metric} />
            ) : (
              <Empty title="No email in this period">
                Send an email, or choose a longer period.
                {!sandbox && ' Test emails are counted only when you include them.'}
              </Empty>
            )
          }
        </Report>
        <div className={styles.pair}>
          <Report
            title="Deliverability"
            description="How mailbox providers see each domain, and what to do next."
            query={health}
            action={
              health.data && (
                <Badge tone={verdicts[health.data.status][1]}>
                  {verdicts[health.data.status][0]}
                </Badge>
              )
            }
          >
            {({ summary }) => (
              <>
                {!domainId && (
                  <p>
                    <WithCode text={summary} />
                  </p>
                )}
                {reports?.length ? (
                  <ul className={`${styles.list} ${styles.spaced}`}>
                    {reports.map((domain) => (
                      <DomainVerdict key={domain.domain_id} domain={domain} />
                    ))}
                  </ul>
                ) : (
                  <Empty title="No domains yet">
                    <Link className={styles.link} href="/domains">
                      Add a domain
                    </Link>{' '}
                    to start sending.
                  </Empty>
                )}
              </>
            )}
          </Report>
          <LiveActivity />
        </div>
        <Report
          title="Bounce reasons"
          description="Why receiving servers refused your email, most common first."
          query={bounces}
        >
          {({ data }) =>
            data.length ? (
              <div className={`table-scroll ${styles.table}`}>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Reason</th>
                      <th scope="col">Type</th>
                      <th scope="col">Mailbox providers</th>
                      <th scope="col" className={styles.number}>
                        Recipients
                      </th>
                      <th scope="col" className={styles.number}>
                        Share
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.slice(0, 10).map((reason) => (
                      <tr key={`${reason.type}/${reason.code}/${reason.message}`}>
                        <td className={styles.reason}>
                          {reason.meaning}
                          <small className={`muted block ${styles.break}`}>
                            {reason.message ?? reason.code}
                          </small>
                        </td>
                        <td>
                          <Badge tone={reason.type === 'Permanent' ? 'bounced' : 'pending'}>
                            {reason.type}
                          </Badge>
                        </td>
                        <td>{reason.providers.slice(0, 3).join(', ')}</td>
                        <td className={styles.number}>{count(reason.count)}</td>
                        <td className={styles.number}>{percent(reason.share)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No bounces in this period">
                Every receiving server accepted your email.
              </Empty>
            )
          }
        </Report>
        <div className={styles.pair}>
          <Report
            title="Delivery speed"
            description="Time from your request until the receiving server accepted the email."
            query={latency}
          >
            {({ data }) =>
              data.length ? (
                <div className={`table-scroll ${styles.table}`}>
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Mailbox provider</th>
                        <th scope="col" className={styles.number}>
                          Recipients
                        </th>
                        <th scope="col" className={styles.number}>
                          Half within
                        </th>
                        <th scope="col" className={styles.number}>
                          95% within
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.slice(0, 10).map((row) => (
                        <tr key={row.provider}>
                          <td className={styles.break}>{row.provider}</td>
                          <td className={styles.number}>{count(row.recipients)}</td>
                          <td className={styles.number}>{duration(row.p50_ms)}</td>
                          <td className={styles.number}>{duration(row.p95_ms)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="Nothing was sent in this period">
                  Delivery times appear after the first email is accepted.
                </Empty>
              )
            }
          </Report>
          <Report
            title="Top links"
            description="The links recipients clicked most in this period."
            query={links}
          >
            {({ data }) =>
              data.length ? (
                <div className={`table-scroll ${styles.table}`}>
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Link</th>
                        <th scope="col" className={styles.number}>
                          People
                        </th>
                        <th scope="col" className={styles.number}>
                          Clicks
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.map((row) => (
                        <tr key={row.link}>
                          <td className={styles.break}>{row.link}</td>
                          <td className={styles.number}>{count(row.unique_clicked)}</td>
                          <td className={styles.number}>{count(row.clicked)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="No clicks in this period">
                  Turn on click tracking on a domain to count clicks.
                </Empty>
              )
            }
          </Report>
        </div>
        <Report
          title="Usage"
          description="Recipients your organization sent to, against its limits."
          query={usage}
        >
          {({ emails, contacts, domains, automation_runs, rate_limit }) => (
            <div className={styles.pair}>
              <div className={styles.stack}>
                <Meter
                  label="Last 24 hours"
                  allowance={emails.daily}
                  reset="The oldest of these stop counting on"
                />
                <Meter label="This month" allowance={emails.monthly} reset="Starts again on" />
              </div>
              <dl className={styles.facts}>
                {[
                  ['Sending access', emails.sending_state.replaceAll('_', ' ')],
                  ['Recipients per minute', count(emails.per_minute_limit)],
                  ['API requests per second', count(rate_limit.limit)],
                  ['Domains', count(domains.used)],
                  ['Contacts', count(contacts.used)],
                  ['Automation runs this month', count(automation_runs.used)],
                ].map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </Report>
      </div>
    </>
  );
}

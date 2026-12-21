'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Download, FlaskConical, Trophy } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ApiError, date, isMissing, useApi } from '../lib/api';
import {
  basicCounts,
  campaignStatus,
  outcomes,
  percent,
  withoutGaps,
  type ActivityUnit,
  type BasicStats,
  type Counts,
  type Moment,
  type SavedAbTest,
  type Statistics,
} from '../lib/campaign-report';
import type { DeliverySettings } from './delivery-mode';
import { Badge, Button, ErrorBox, Loading } from './ui';
import platform from './platform.module.css';
import styles from './campaign-report.module.css';

type Campaign = {
  id: string;
  status: string;
  error: string | null;
  stats: BasicStats;
  decide_at?: string | null;
  winner?: number | null;
} & Partial<SavedAbTest>;
type Links = {
  data: { id: string; url: string; clicks: number; unique_clicks: number }[];
  has_more: boolean;
};
type Recipients = {
  data: {
    id: string;
    email: string;
    outcome: string;
    reason: string | null;
    variant: string | null;
  }[];
  has_more: boolean;
};

const whole = (value: number) => value.toLocaleString();

export function DeliveryNotice() {
  const { data } = useApi<DeliverySettings>('platform/settings', 30000);
  if (!data || data.delivery_mode === 'live') return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <section className={styles.notice} role="status" aria-label="Test mode">
      <FlaskConical size={20} aria-hidden="true" />
      <div>
        <strong>
          {capture
            ? 'Test mode: emails are captured, not delivered'
            : `Test mode: every email goes to ${data.redirect_to}`}
        </strong>
        <p>
          Your contacts receive nothing. Results on this page come from test emails.{' '}
          {capture && <Link href="/test-inbox">Open test inbox</Link>}
        </p>
      </div>
    </section>
  );
}

export function useTestModeText() {
  const { data } = useApi<DeliverySettings>('platform/settings', 30000);
  if (!data || data.delivery_mode === 'live') return '';
  return data.delivery_mode === 'capture'
    ? 'Test mode is on: emails are captured in the test inbox and nobody receives them. '
    : `Test mode is on: every email goes to ${data.redirect_to} instead of your contacts. `;
}

function Tile({ label, value, rate, note }: Record<'label' | 'value' | 'rate' | 'note', string>) {
  return (
    <div className={styles.tile}>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {rate && <span>{rate}</span>}
        {note && <small>{note}</small>}
      </dd>
    </div>
  );
}

function Tiles({ counts }: { counts: Statistics }) {
  const base = counts.delivered;
  const tiles = [
    ['Recipients', counts.recipients, '', ''],
    ['Delivered', base, percent(base, counts.sent), 'Handed over without a bounce'],
    [
      'Opened',
      counts.opened,
      percent(counts.opened, base),
      'An estimate: some mail apps hide or fake opens',
    ],
    ['Clicked', counts.clicked, percent(counts.clicked, base), ''],
    ['Bounced', counts.bounced, percent(counts.bounced, counts.sent), ''],
    ['Marked as spam', counts.complained, percent(counts.complained, base), ''],
    ['Unsubscribed', counts.unsubscribed, percent(counts.unsubscribed, base), ''],
    [
      'Not sent',
      counts.skipped + counts.failed + counts.canceled,
      '',
      'Unsubscribed, blocked, failed or cancelled',
    ],
  ] as const;
  return (
    <dl className={styles.tiles}>
      {tiles.map(([label, value, rate, note]) => (
        <Tile key={label} label={label} value={whole(value)} rate={rate} note={note} />
      ))}
    </dl>
  );
}

function SendingProgress({ campaign, counts }: { campaign: Campaign; counts: Statistics }) {
  if (campaign.status !== 'sending') return null;
  const done = counts.recipients - counts.pending;
  const testing = Boolean(campaign.test_percent) && campaign.winner == null;
  return (
    <div role="status">
      <div className={platform.row}>
        <strong className="strong">
          {campaignStatus(campaign).label === 'Paused' ? 'Sending is paused' : 'Sending'}
        </strong>
        <span>
          {whole(done)} of {whole(counts.recipients)}
        </span>
      </div>
      <progress
        className={styles.progress}
        aria-label="Sending progress"
        max={counts.recipients || 1}
        value={done}
      />
      {testing && counts.pending > 0 && (
        <p className={platform.note}>
          {campaign.decide_at
            ? `The test group has its emails. The winner is chosen ${date(campaign.decide_at)}, then it goes to everyone else.`
            : 'The test group gets its emails first. The rest wait for the winner.'}
        </p>
      )}
    </div>
  );
}

function AbResults({ campaign, counts }: { campaign: Campaign; counts: Statistics }) {
  const versions = campaign.variants ?? [];
  if (!versions.length || !counts.variants.length) return null;
  const metric = campaign.winner_metric === 'click' ? 'clicks' : 'opens';
  const winner = campaign.winner == null ? undefined : versions[campaign.winner];
  const finished = campaign.status === 'sent';
  const { rest } = counts;
  const numbers = (row: Counts | undefined) => (
    <>
      <td className={platform.number}>{whole(row?.sent ?? 0)}</td>
      <td className={platform.number}>
        {whole(row?.opened ?? 0)} ({percent(row?.opened ?? 0, row?.delivered ?? 0)})
      </td>
      <td className={platform.number}>
        {whole(row?.clicked ?? 0)} ({percent(row?.clicked ?? 0, row?.delivered ?? 0)})
      </td>
    </>
  );
  return (
    <section className="panel" aria-label="A/B test results">
      <h2>A/B test</h2>
      <p className="muted">
        {winner
          ? `Version ${winner.name} won with the best share of ${metric}. It went to everyone outside the test.`
          : !campaign.test_percent
            ? 'Every version goes to an equal part of the audience.'
            : finished
              ? `No version got any ${metric} in time, so version ${versions[0]!.name} went to everyone else.`
              : `The version with the best share of ${metric} goes to everyone else.`}
      </p>
      {campaign.test_percent && (
        <p className="small muted">Each version counts only the people in the test.</p>
      )}
      <div className={platform.table}>
        <table aria-label="Versions">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col" className={platform.number}>
                Sent
              </th>
              <th scope="col" className={platform.number}>
                Opened
              </th>
              <th scope="col" className={platform.number}>
                Clicked
              </th>
            </tr>
          </thead>
          <tbody>
            {versions.map((version) => {
              const row = counts.variants.find((item) => item.name === version.name);
              return (
                <tr key={version.name}>
                  <td className={platform.break}>
                    <strong>{version.name}</strong> · {version.subject}{' '}
                    {row?.winner && (
                      <span className={styles.winner}>
                        <Trophy size={14} aria-hidden="true" /> Winner
                      </span>
                    )}
                  </td>
                  {numbers(row)}
                </tr>
              );
            })}
            {!!rest?.sent && (
              <tr>
                <td className={platform.break}>
                  <strong>Everyone else</strong> · got version {(winner ?? versions[0]!).name}
                </td>
                {numbers(rest)}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const series = [
  ['opened', 'Opened'],
  ['clicked', 'Clicked'],
  ['delivered', 'Delivered'],
  ['unsubscribed', 'Unsubscribed'],
] as const;
function periodName(value: string, unit: ActivityUnit) {
  return new Date(value).toLocaleString(
    undefined,
    unit === 'day'
      ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
      : { ...(unit === 'hour' ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' },
  );
}

function Activity({ unit, data }: { unit: ActivityUnit; data: Moment[] }) {
  const [shown, setShown] = useState<(typeof series)[number][0]>('opened');
  const rows = withoutGaps(unit, data);
  const label = series.find(([key]) => key === shown)![1];
  return (
    <section className="panel" aria-label="Activity over time">
      <div className="panel-heading">
        <h2>Activity over time</h2>
        <select
          className={platform.compactSelect}
          aria-label="Activity to show"
          value={shown}
          onChange={(event) => setShown(event.target.value as typeof shown)}
        >
          {series.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <p className="small muted">
        First time each person did this, per {unit}
        {unit === 'day' ? ' (UTC)' : ''}.
      </p>
      <div className="metrics-chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ left: -12, right: 4 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="at"
              tickFormatter={(value) => periodName(String(value), unit)}
              tick={{ fontSize: 12, fill: 'var(--muted)' }}
              tickLine={false}
              axisLine={{ stroke: 'var(--border)' }}
              minTickGap={24}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fontSize: 12, fill: 'var(--muted)' }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              cursor={{ fill: 'var(--hover)' }}
              labelFormatter={(value) => periodName(String(value), unit)}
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
              dataKey={shown}
              name={label}
              fill="var(--accent)"
              maxBarSize={24}
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className={platform.numbers}>
        <summary>Show the numbers</summary>
        <div className={platform.table} tabIndex={0} role="group" aria-label="Activity numbers">
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                {series.map(([key, name]) => (
                  <th scope="col" className={platform.number} key={key}>
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.at}>
                  <td>{periodName(row.at, unit)}</td>
                  {series.map(([key]) => (
                    <td className={platform.number} key={key}>
                      {whole(row[key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function ClickedLinks({ id, live }: { id: string; live: number }) {
  const query = useApi<Links>(`platform/broadcasts/${id}/clicked-links?limit=10`, live);
  return (
    <section className="panel" aria-label="Most clicked links">
      <h2 className={styles.title}>Most clicked links</h2>
      <ErrorBox error={query.error} />
      {query.isPending && <Loading />}
      {query.data &&
        (query.data.data.length ? (
          <div className={platform.table}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Link</th>
                  <th scope="col" className={platform.number}>
                    People
                  </th>
                  <th scope="col" className={platform.number}>
                    Clicks
                  </th>
                </tr>
              </thead>
              <tbody>
                {query.data.data.map((link) => (
                  <tr key={link.id}>
                    <td className={platform.break}>{link.url}</td>
                    <td className={platform.number}>{whole(link.unique_clicks)}</td>
                    <td className={platform.number}>{whole(link.clicks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Nobody has clicked a link yet.</p>
        ))}
    </section>
  );
}

const filters = [
  ['', 'Everyone'],
  ['delivered', 'Delivered'],
  ['opened', 'Opened'],
  ['clicked', 'Clicked'],
  ['bounced', 'Bounced'],
  ['complained', 'Marked as spam'],
  ['unsubscribed', 'Unsubscribed'],
  ['unsent', 'Not sent'],
];
async function downloadRecipients(id: string, filter: URLSearchParams) {
  const response = await fetch(
    `/api/platform/broadcasts/${id}/recipients?${new URLSearchParams([...filter, ['format', 'csv']])}`,
  );
  if (!response.ok) {
    const { message } = (await response.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(message ?? 'The export failed. Try again.', response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'recipients.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function RecipientTable({ id, live, versions }: { id: string; live: number; versions: boolean }) {
  const [type, setType] = useState('');
  const [email, setEmail] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const filter = new URLSearchParams();
  if (type) filter.set('type', type);
  if (email.trim()) filter.set('email', email.trim());
  const params = new URLSearchParams([...filter, ['limit', '25']]);
  if (cursors.length) params.set('after', cursors.at(-1)!);
  const query = useApi<Recipients>(`platform/broadcasts/${id}/recipients?${params}`, live, true);
  const rows = query.data?.data ?? [];
  return (
    <section className="panel" aria-label="Recipients">
      <div className="panel-heading">
        <h2>Recipients</h2>
        <Button
          disabled={exporting}
          onClick={() => {
            setExporting(true);
            setExportError(undefined);
            void downloadRecipients(id, filter)
              .catch(setExportError)
              .finally(() => setExporting(false));
          }}
        >
          <Download size={15} aria-hidden="true" /> {exporting ? 'Exporting…' : 'Export CSV'}
        </Button>
      </div>
      <ErrorBox error={exportError} />
      <div className={platform.filters}>
        <select
          aria-label="Filter recipients"
          value={type}
          onChange={(event) => {
            setType(event.target.value);
            setCursors([]);
          }}
        >
          {filters.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Search recipients by email"
          placeholder="Search by email"
          maxLength={254}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setCursors([]);
          }}
        />
      </div>
      <ErrorBox error={query.error} />
      {query.isPending && <Loading />}
      {query.data &&
        (rows.length ? (
          <div className={`${platform.table} ${platform.spaced}`}>
            <table aria-label="Recipients">
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  {versions && <th scope="col">Version</th>}
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const outcome = outcomes[row.outcome] ?? { label: row.outcome, tone: '' };
                  return (
                    <tr key={row.id}>
                      <td className={platform.break}>{row.email}</td>
                      {versions && <td>{row.variant ?? '—'}</td>}
                      <td>
                        <Badge tone={outcome.tone || 'neutral'}>{outcome.label}</Badge>
                        {row.reason && <p className={platform.note}>{row.reason}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={`muted ${platform.spaced}`}>No recipients match.</p>
        ))}
      {(cursors.length > 0 || query.data?.has_more) && (
        <div className={`actions ${platform.spaced}`}>
          <Button
            className="compact"
            disabled={!cursors.length || query.isFetching}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Previous
          </Button>
          <Button
            className="compact"
            disabled={!query.data?.has_more || query.isFetching}
            onClick={() => setCursors([...cursors, rows.at(-1)!.id])}
          >
            Next
          </Button>
        </div>
      )}
    </section>
  );
}

export function CampaignReport({ campaign }: { campaign: Campaign }) {
  const live = campaign.status === 'sending' ? 3000 : 10000;
  const query = useApi<Statistics>(`platform/broadcasts/${campaign.id}/statistics`, live);
  const missing = isMissing(query.error);
  const counts = query.data ?? (missing ? basicCounts(campaign.stats) : undefined);
  const activity = query.data?.activity;
  return (
    <>
      <section className="panel" aria-label="Campaign results">
        <h2 className={styles.title}>Results</h2>
        {!missing && <ErrorBox error={query.error} />}
        {!counts && query.isPending && <Loading />}
        {counts && (
          <div className={platform.stack}>
            <SendingProgress campaign={campaign} counts={counts} />
            <Tiles counts={counts} />
            {!!counts.reasons.length && (
              <div>
                <strong className="strong">Why some emails were not sent</strong>
                <ul className={platform.steps}>
                  {counts.reasons.map((row) => (
                    <li key={row.reason}>
                      {row.reason} ({whole(row.count)})
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>
      {query.data && (
        <>
          <AbResults campaign={campaign} counts={query.data} />
          {activity?.unit && <Activity unit={activity.unit} data={activity.data} />}
          <ClickedLinks id={campaign.id} live={live} />
          <RecipientTable
            id={campaign.id}
            live={live}
            versions={Boolean(campaign.variants?.length)}
          />
        </>
      )}
    </>
  );
}

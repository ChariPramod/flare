'use client';

import { FlaskConical, Info, Trophy } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { date, isMissing, useApi } from '../lib/api';
import {
  basicCounts,
  campaignStatus,
  percent,
  type BasicStats,
  type Counts,
  type SavedAbTest,
  type Statistics,
} from '../lib/campaign-report';
import { compareHref } from '../lib/campaign-compare';
import { averagesOf, type Comparison, type Devices } from '../lib/campaign-root';
import { peopleHref, RecipientTable } from './campaign-recipients';
import {
  deviceSlices,
  linkNames,
  overTime,
  ratesOf,
  type ClickedLink,
  type RateKey,
} from './campaign-report-data';
import type { DeliverySettings } from './delivery-mode';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card, CardHeader, Tray, TrayCards, TrayFooter } from './ds/card';
import { DonutChart, FunnelChart, LineChart } from './ds/chart';
import { FirstCount } from './ds/chart/first-count';
import { useDraw } from './ds/chart/motion';
import { DataTable, TableNumber, TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { durations, formatNumber } from './ds/motion';
import { Progress } from './ds/progress';
import { RankedBars } from './ds/ranked-bars';
import { Select, SelectItem } from './ds/select';
import { Skeleton, SkeletonSwap, SkeletonText, SkeletonTile } from './ds/skeleton';
import { ChangeChip } from './ds/stat-tile';
import { TextLink } from './ds/text-link';
import { useQuiet } from './side-panel/sections/data';
import { clock } from './side-panel/sections/numbers';
import styles from './campaign-report.module.css';

type Campaign = {
  id: string;
  status: string;
  error: string | null;
  stats: BasicStats;
  name?: string;
  sender?: string;
  started_at?: string | null;
  decide_at?: string | null;
  winner?: number | null;
} & Partial<SavedAbTest>;

export function DeliveryNotice() {
  const { data } = useApi<DeliverySettings>('platform/settings', 30000);
  if (!data || data.delivery_mode === 'live') return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <Banner
      aria-label="Test mode"
      tone="amber"
      icon={<FlaskConical size={18} />}
      title={
        capture
          ? 'Test mode: emails are captured, not delivered'
          : `Test mode: every email goes to ${data.redirect_to}`
      }
    >
      Your contacts receive nothing. Results on this page come from test emails.{' '}
      {capture && <TextLink href="/test-inbox">Open test inbox</TextLink>}
    </Banner>
  );
}

export function useTestModeText() {
  const { data } = useApi<DeliverySettings>('platform/settings', 30000);
  if (!data || data.delivery_mode === 'live') return '';
  return data.delivery_mode === 'capture'
    ? 'Test mode is on: emails are captured in the test inbox and nobody receives them. '
    : `Test mode is on: every email goes to ${data.redirect_to} instead of your contacts. `;
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;
const decimalsOf = (value: number) => (Number.isInteger(oneDecimal(value)) ? 0 : 1);

function RateTile({
  label,
  href,
  value,
  known,
  average,
  early,
  goodWhen,
  note,
}: {
  label: string;
  href?: string;
  value: number;
  known: boolean;
  average?: number;
  early: boolean;
  goodWhen: 'up' | 'down';
  note: string;
}) {
  const id = useId();
  const { ref, draw } = useDraw<HTMLElement>(durations[6]);
  return (
    <Card
      ref={ref}
      data-draw={draw}
      role="group"
      aria-labelledby={id}
      title={note}
      data-opens={href !== undefined || undefined}
      className={styles.rate}
    >
      <h3 id={id}>{href === undefined ? label : <Link href={href}>{label}</Link>}</h3>
      {known ? (
        <FirstCount
          draw={draw}
          value={value}
          decimals={decimalsOf(value)}
          unit="%"
          className={styles.rateValue}
          unitClassName={styles.rateUnit}
        />
      ) : (
        <span className={styles.rateValue}>—</span>
      )}
      <p>
        {known && average !== undefined ? (
          <>
            <span>Average {formatNumber(average, decimalsOf(average))}%</span>
            {!early && (
              <ChangeChip
                change={oneDecimal(value) - oneDecimal(average)}
                goodWhen={goodWhen}
                unit=" pt"
              />
            )}
          </>
        ) : (
          <span>{note}</span>
        )}
      </p>
    </Card>
  );
}

const rateTiles: [RateKey, string, 'up' | 'down', 'sent' | 'delivered'][] = [
  ['delivered', 'Delivered', 'up', 'sent'],
  ['opened', 'Opened', 'up', 'delivered'],
  ['clicked', 'Clicked', 'up', 'delivered'],
  ['bounced', 'Bounced', 'down', 'sent'],
  ['unsubscribed', 'Unsubscribed', 'down', 'delivered'],
];

function useAverages(id: string, on: boolean) {
  const { data } = useQuiet<Comparison>(on ? `platform/broadcasts/${id}/comparison` : undefined);
  return { averages: averagesOf(data), campaigns: data?.compared_with ?? 0 };
}

function Rates({
  campaign,
  counts,
  compare,
  updated,
}: {
  campaign: Campaign;
  counts: Statistics;
  compare: boolean;
  updated?: number;
}) {
  const { averages, campaigns } = useAverages(campaign.id, compare);
  const rates = ratesOf(counts);
  const early =
    Boolean(campaign.started_at) && Date.now() - Date.parse(campaign.started_at!) < 86_400_000;
  const unsent = counts.skipped + counts.failed + counts.canceled;
  const people = (type: string, count: number) =>
    compare && count ? peopleHref(campaign.id, type) : undefined;
  const totals = [
    ['Recipients', counts.recipients, ''],
    ['Sent', counts.sent, undefined],
    ['Not sent', unsent, 'unsent'],
    ['Marked as spam', counts.complained, 'complained'],
  ] as const;
  return (
    <Tray data-tour="broadcasts-results">
      <TrayCards className={styles.rates}>
        {rateTiles.map(([key, label, goodWhen, base]) => (
          <RateTile
            key={key}
            label={label}
            href={people(key, counts[key])}
            value={rates[key]}
            known={counts[base] > 0}
            average={averages[key]}
            early={early && (key === 'opened' || key === 'clicked')}
            goodWhen={goodWhen}
            note={`${formatNumber(counts[key])} of ${formatNumber(counts[base])} ${base}`}
          />
        ))}
      </TrayCards>
      <TrayFooter className={styles.foot}>
        <dl className={styles.totals}>
          {totals.map(([label, value, type]) => {
            const href = type === undefined ? undefined : people(type, value);
            return (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {href ? (
                    <TextLink href={href} aria-label={`${label}: ${formatNumber(value)}`}>
                      {formatNumber(value)}
                    </TextLink>
                  ) : (
                    formatNumber(value)
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
        <span>
          {campaigns > 0 ? (
            <TextLink href={compareHref([campaign.id])}>
              Compared with your last {campaigns === 1 ? 'campaign' : `${campaigns} campaigns`}
            </TextLink>
          ) : (
            updated && `Updated ${clock(new Date(updated))}`
          )}
        </span>
      </TrayFooter>
    </Tray>
  );
}

function SendingProgress({ campaign, counts }: { campaign: Campaign; counts: Statistics }) {
  if (campaign.status !== 'sending') return null;
  const waiting = campaignStatus(campaign).label === 'Waiting';
  const testing = Boolean(campaign.test_percent) && campaign.winner == null;
  return (
    <Card role="status" className={styles.progress}>
      <Progress
        labelled
        label={waiting ? 'Waiting to go on' : 'Sending'}
        tone={waiting ? 'amber' : 'sage'}
        value={counts.recipients - counts.pending}
        max={counts.recipients || 1}
      />
      {testing && counts.pending > 0 && (
        <p>
          {campaign.decide_at
            ? `The test group has its emails. The winner is chosen ${date(campaign.decide_at)}, then it goes to everyone else.`
            : 'The test group gets its emails first. The rest wait for the winner.'}
        </p>
      )}
    </Card>
  );
}

type VersionRow = { id: string; name: string; subject: string; winner: boolean; counts?: Counts };

function AbResults({ campaign, counts }: { campaign: Campaign; counts: Statistics }) {
  const versions = campaign.variants ?? [];
  if (!versions.length || !counts.variants.length) return null;
  const metric = campaign.winner_metric === 'click' ? 'clicks' : 'opens';
  const winner = campaign.winner == null ? undefined : versions[campaign.winner];
  const story = winner
    ? `Version ${winner.name} won with the best share of ${metric}. It went to everyone outside the test.`
    : !campaign.test_percent
      ? 'Every version goes to an equal part of the audience.'
      : campaign.status === 'sent'
        ? `No version got any ${metric} in time, so version ${versions[0]!.name} went to everyone else.`
        : `The version with the best share of ${metric} goes to everyone else.`;
  const rows: VersionRow[] = versions.map((version) => {
    const row = counts.variants.find((item) => item.name === version.name);
    return {
      id: version.name,
      name: `Version ${version.name}`,
      subject: version.subject,
      winner: row?.winner ?? false,
      counts: row,
    };
  });
  if (counts.rest?.sent)
    rows.push({
      id: 'rest',
      name: 'Everyone else',
      subject: `Got version ${(winner ?? versions[0]!).name}`,
      winner: false,
      counts: counts.rest,
    });
  const share = (key: 'opened' | 'clicked') => (row: VersionRow) =>
    `${formatNumber(row.counts?.[key] ?? 0)} (${percent(row.counts?.[key] ?? 0, row.counts?.delivered ?? 0)})`;
  return (
    <section aria-label="A/B test results" className={styles.versions}>
      <header>
        <h2>A/B test</h2>
        <p>
          {story}
          {campaign.test_percent ? ' Each version counts only the people in the test.' : ''}
        </p>
      </header>
      <DataTable
        label="Versions"
        noun="versions"
        rows={rows}
        rowId={(row) => row.id}
        lines={2}
        columns={[
          {
            id: 'version',
            header: 'Version',
            cell: (row) => (
              <TableTitle
                title={row.name}
                detail={row.subject}
                badge={
                  row.winner && (
                    <Badge tone="sage" icon={<Trophy />}>
                      Winner
                    </Badge>
                  )
                }
              />
            ),
          },
          { id: 'opened', header: 'Opened', kind: 'number', width: 132, cell: share('opened') },
          { id: 'clicked', header: 'Clicked', kind: 'number', width: 132, cell: share('clicked') },
          {
            id: 'sent',
            header: 'Sent',
            kind: 'number',
            cell: (row) => <TableNumber value={row.counts?.sent ?? 0} />,
          },
        ]}
      />
    </section>
  );
}

const measures = {
  engagement: 'Opens and clicks',
  delivered: 'Delivered',
  unsubscribed: 'Unsubscribed',
} as const;
type Shown = keyof typeof measures;

function OverTime({ activity }: { activity: NonNullable<Statistics['activity']> }) {
  const [shown, setShown] = useState<Shown>('engagement');
  const { labels, titles, values } = overTime(activity);
  const { unit } = activity;
  return (
    <Card role="region" aria-label="Activity over time" className={styles.chart}>
      <LineChart
        key={shown}
        area
        name={`${measures[shown]} over time`}
        summary={
          unit
            ? `First time each person did this, per ${unit}${unit === 'day' ? ' (UTC)' : ''}`
            : 'First time each person did this'
        }
        pointName="Time"
        height={220}
        labels={labels}
        titles={titles}
        series={
          shown === 'engagement'
            ? [
                { key: 'opened', name: 'Opened', values: values('opened') },
                { key: 'clicked', name: 'Clicked', values: values('clicked'), color: 'ink' },
              ]
            : [
                {
                  key: shown,
                  name: measures[shown],
                  values: values(shown),
                  color: shown === 'unsubscribed' ? 'amber' : 'sage',
                },
              ]
        }
        picker={
          <Select
            size="sm"
            aria-label="Activity to show"
            value={shown}
            onValueChange={(value) => setShown(value as Shown)}
            className={styles.picker}
          >
            {Object.entries(measures).map(([value, name]) => (
              <SelectItem key={value} value={value}>
                {name}
              </SelectItem>
            ))}
          </Select>
        }
        empty={
          shown === 'engagement'
            ? 'Nobody has opened it yet. Opens and clicks appear here as they happen.'
            : shown === 'delivered'
              ? 'Nothing has been delivered yet.'
              : 'Nobody has unsubscribed.'
        }
      />
    </Card>
  );
}

function OpenedOn({ id, live }: { id: string; live: number }) {
  const query = useApi<Devices>(`platform/broadcasts/${id}/devices`, live);
  const { devices = [], clients = [], machine_opened: machines = 0 } = query.data ?? {};
  const slices = deviceSlices(devices);
  const apps = clients
    .filter(({ opened }) => opened > 0)
    .toSorted((one, other) => other.opened - one.opened)
    .slice(0, 4);
  return (
    <Card role="region" aria-label="Opened on" className={styles.chart}>
      <SkeletonSwap loading={query.isPending} skeleton={<Skeleton height={300} width="100%" />}>
        <DonutChart
          name="Opened on"
          summary="The device and the app of everyone who opened"
          unit={query.data?.opened === 1 ? 'person' : 'people'}
          slices={slices}
          empty={
            query.error ? (
              <>
                We could not load the devices.{' '}
                <TextLink onClick={() => void query.refetch()}>Try again</TextLink>
              </>
            ) : (
              'Nobody has opened it yet.'
            )
          }
        />
        {apps.length > 0 && (
          <p className={styles.apps}>
            Read in{' '}
            {apps.map(({ client, opened }) => `${client} (${formatNumber(opened)})`).join(', ')}.
            {machines > 0 &&
              ` ${formatNumber(machines)} more ${machines === 1 ? 'open was' : 'opens were'} made by mail apps, not by people.`}
          </p>
        )}
      </SkeletonSwap>
    </Card>
  );
}

function ClickedLinks({ id, live }: { id: string; live: number }) {
  const query = useApi<{ data: ClickedLink[]; has_more: boolean }>(
    `platform/broadcasts/${id}/clicked-links?limit=10`,
    live,
  );
  const links = query.data?.data ?? [];
  const { host, names } = linkNames(links);
  const clicks = links.reduce((sum, link) => sum + link.clicks, 0);
  return (
    <Card role="region" aria-label="Most clicked links" className={styles.chart}>
      <CardHeader
        title="Most clicked links"
        description={
          links.length ? `People per link${host && ` on ${host}`}` : 'People who clicked each link'
        }
        action={
          links.length > 0 && (
            <span className={styles.mono}>
              {formatNumber(clicks)}
              {query.data?.has_more && '+'} {clicks === 1 ? 'click' : 'clicks'}
            </span>
          )
        }
      />
      <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={5} />}>
        {query.error && !query.data ? (
          <EmptyState
            kind="failure"
            size="compact"
            action={
              <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
            }
          >
            {query.error.message}
          </EmptyState>
        ) : links.length ? (
          <RankedBars
            label="People who clicked each link"
            items={links.map((link, index) => ({
              name: names[index]!,
              value: link.unique_clicks,
              href: peopleHref(id, 'clicked', { link: link.url }),
            }))}
          />
        ) : (
          <EmptyState size="compact" picture={<EmptyPicture name="events" />}>
            Nobody has clicked a link yet.
          </EmptyState>
        )}
      </SkeletonSwap>
    </Card>
  );
}

function ReportSkeleton() {
  return (
    <div className={styles.report}>
      <Tray>
        <TrayCards className={styles.rates}>
          {rateTiles.map(([key]) => (
            <SkeletonTile key={key} />
          ))}
        </TrayCards>
      </Tray>
      <div className={styles.pair}>
        <Card>
          <Skeleton height={320} width="100%" />
        </Card>
        <Card>
          <Skeleton height={320} width="100%" />
        </Card>
      </div>
    </div>
  );
}

export function CampaignReport({ campaign }: { campaign: Campaign }) {
  const live = campaign.status === 'sending' ? 3000 : 10000;
  const query = useApi<Statistics>(`platform/broadcasts/${campaign.id}/statistics`, live);
  const missing = isMissing(query.error);
  const counts = query.data ?? (missing ? basicCounts(campaign.stats) : undefined);
  return (
    <div className={styles.box}>
      {query.error && !missing && (
        <Banner
          tone="red"
          title={query.data ? 'These numbers may be out of date' : 'We could not load the results'}
          className={styles.failure}
          action={
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          {query.error.message}
        </Banner>
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the results"
        skeleton={<ReportSkeleton />}
      >
        {counts && (
          <div className={styles.report}>
            <section aria-label="Campaign results" className={styles.report}>
              <h2 className="visually-hidden">Results</h2>
              <SendingProgress campaign={campaign} counts={counts} />
              <Rates
                campaign={campaign}
                counts={counts}
                compare={!missing}
                updated={query.data && query.dataUpdatedAt}
              />
              {counts.reasons.length > 0 && (
                <Banner icon={<Info size={18} />} title="Why some emails were not sent">
                  <ul className={styles.reasons}>
                    {counts.reasons.map((row) => (
                      <li key={row.reason}>
                        {missing ? (
                          row.reason
                        ) : (
                          <TextLink
                            href={peopleHref(campaign.id, 'unsent', { reason: row.reason })}
                            variant="inherit"
                          >
                            {row.reason}
                          </TextLink>
                        )}{' '}
                        ({formatNumber(row.count)})
                      </li>
                    ))}
                  </ul>
                </Banner>
              )}
              <div className={styles.pair} data-alone={missing || undefined}>
                <Card className={styles.chart}>
                  <FunnelChart
                    name="From sent to clicked"
                    summary="Opens are an estimate: some mail apps hide or fake opens"
                    height={220}
                    steps={[
                      { name: 'Sent', value: counts.sent },
                      { name: 'Delivered', value: counts.delivered },
                      { name: 'Opened', value: counts.opened },
                      { name: 'Clicked', value: counts.clicked },
                    ]}
                    empty="No email has gone out yet."
                  />
                </Card>
                {!missing && <OpenedOn id={campaign.id} live={live} />}
              </div>
            </section>
            {query.data && (
              <>
                <AbResults campaign={campaign} counts={query.data} />
                <div className={styles.pair}>
                  <OverTime activity={query.data.activity ?? { unit: null, data: [] }} />
                  <ClickedLinks id={campaign.id} live={live} />
                </div>
                <RecipientTable
                  campaign={campaign}
                  counts={query.data}
                  live={live}
                  versions={Boolean(campaign.variants?.length)}
                />
              </>
            )}
          </div>
        )}
      </SkeletonSwap>
    </div>
  );
}

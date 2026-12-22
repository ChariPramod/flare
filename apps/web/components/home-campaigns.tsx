'use client';

import { Plus } from 'lucide-react';
import { isMissing, useApi } from '../lib/api';
import { campaignResults } from '../lib/campaign-home';
import { campaignStatus, type Statistics } from '../lib/campaign-report';
import { peopleHref } from './campaign-recipients';
import { rateText, sinceSending } from './campaign-report-data';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Button } from './ds/button';
import { Card, Tray, TrayHeader } from './ds/card';
import { LineChart } from './ds/chart';
import { DataList, DataListItem } from './ds/data-list';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { formatNumber } from './ds/motion';
import { Progress } from './ds/progress';
import { TextLink } from './ds/text-link';
import { goesOut, sentAt, type Campaign } from './home-summary';
import styles from './home.module.css';
import { when } from './side-panel/sections/numbers';

const statusTones: Record<string, Tone> = {
  sent: 'sage',
  accepted: 'blue',
  scheduled: 'blue',
  pending: 'amber',
  failed: 'red',
};

function CampaignPill({ campaign }: { campaign: Campaign }) {
  const { label, tone } = campaignStatus(campaign);
  return (
    <StatusPill tone={statusTones[tone]} live={label === 'Sending'}>
      {label}
    </StatusPill>
  );
}

function Rate({
  label,
  share,
  count,
  href,
}: {
  label: string;
  share: string;
  count?: number;
  href: string;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <strong>
          {count ? (
            <TextLink href={href} variant="inherit" aria-label={`${label}: ${share}`}>
              {share}
            </TextLink>
          ) : (
            share
          )}
        </strong>
        {count !== undefined && <span>{formatNumber(count)}</span>}
      </dd>
    </div>
  );
}

export function LastCampaign({ campaign }: { campaign: Campaign }) {
  const sending = ['queued', 'waiting'].includes(campaign.status);
  const query = useApi<Statistics>(
    `platform/broadcasts/${campaign.id}/statistics`,
    sending ? 5000 : 30000,
  );
  const counts = query.data ?? campaign.results;
  const activity = query.data?.activity;
  const line = sinceSending(activity ?? { unit: null, data: [] });
  const at = new Date(sentAt(campaign));
  return (
    <Tray role="region" aria-label="Last campaign" data-tour="home-last" className={styles.hero}>
      <TrayHeader
        title={
          <span className={styles.heroTitle}>
            <span>{campaign.name}</span>
            <CampaignPill campaign={campaign} />
            <time dateTime={at.toISOString()}>{when(at.toISOString())}</time>
          </span>
        }
        action={
          <TextLink href={`/broadcasts/${campaign.id}`} arrow>
            See report
          </TextLink>
        }
      />
      <Card className={styles.heroCard}>
        {sending && counts && (
          <Progress
            labelled
            label="Sent so far"
            value={counts.sent}
            max={counts.recipients}
            tone="sage"
          />
        )}
        {counts && (
          <dl className={styles.rates}>
            <Rate
              label="Delivered"
              href={peopleHref(campaign.id, 'delivered')}
              share={rateText(counts.delivered, counts.sent)}
              count={counts.delivered}
            />
            <Rate
              label="Opened"
              href={peopleHref(campaign.id, 'opened')}
              share={rateText(counts.opened, counts.delivered)}
              count={counts.opened}
            />
            <Rate
              label="Clicked"
              href={peopleHref(campaign.id, 'clicked')}
              share={rateText(counts.clicked, counts.delivered)}
              count={counts.clicked}
            />
            {!isMissing(query.error) && (
              <Rate
                label="Unsubscribed"
                href={peopleHref(campaign.id, 'unsubscribed')}
                share={query.data ? rateText(query.data.unsubscribed, counts.delivered) : '—'}
                count={query.data?.unsubscribed}
              />
            )}
          </dl>
        )}
        {!isMissing(query.error) && (
          <LineChart
            area
            name="Opens and clicks since sending"
            summary="Running total. Some mail apps hide or fake opens."
            className={styles.heroChart}
            height={200}
            loading={query.isPending}
            labels={line.labels}
            titles={line.titles}
            pointName="Time"
            series={[
              { key: 'opened', name: 'Opened', values: line.opened },
              { key: 'clicked', name: 'Clicked', values: line.clicked, color: 'ink' },
            ]}
            empty={
              query.error && !query.data ? (
                <>
                  We could not load the opens and clicks.{' '}
                  <TextLink onClick={() => void query.refetch()}>Try again</TextLink>
                </>
              ) : (
                'Opens and clicks appear here as people read the email.'
              )
            }
          />
        )}
      </Card>
    </Tray>
  );
}

export function FirstCampaign({ started, writable }: { started: boolean; writable: boolean }) {
  return (
    <Card className={`${styles.hero} ${styles.first}`}>
      <EmptyState
        picture={<EmptyPicture name="campaigns" />}
        headingLevel={2}
        title={started ? 'Your first campaign is almost there' : 'Send your first campaign'}
        action={
          writable && (
            <Button
              variant="primary"
              href={started ? '/broadcasts' : '/broadcasts?create=1'}
              leading={started ? undefined : <Plus size={16} aria-hidden="true" />}
            >
              {started ? 'Open campaigns' : 'Create a campaign'}
            </Button>
          )
        }
        secondary={
          writable &&
          !started && (
            <Button variant="ghost" href="/templates">
              Start from a template
            </Button>
          )
        }
      >
        {started
          ? 'Open it, send yourself a test, then send it for real. Its results appear here.'
          : 'Write an email, choose who gets it, and send yourself a test first. Its results appear here.'}
      </EmptyState>
    </Card>
  );
}

function detailOf(campaign: Campaign) {
  if (campaign.status === 'scheduled')
    return campaign.scheduled_at ? goesOut(campaign.scheduled_at, new Date()) : 'Scheduled';
  if (campaign.status === 'draft') return 'Not sent yet';
  return campaignResults(campaign);
}

export function RecentCampaigns({ campaigns }: { campaigns: Campaign[] }) {
  return (
    <DataList
      title="Recent campaigns"
      className={styles.recent}
      action={
        <TextLink href="/broadcasts" arrow>
          All campaigns
        </TextLink>
      }
    >
      {campaigns.map((campaign) => (
        <DataListItem
          key={campaign.id}
          href={`/broadcasts/${campaign.id}`}
          title={campaign.name}
          badge={campaign.variants?.length ? <Badge variant="outline">A/B test</Badge> : undefined}
          detail={detailOf(campaign)}
          status={<CampaignPill campaign={campaign} />}
          value={when(
            campaign.status === 'scheduled' && campaign.scheduled_at
              ? campaign.scheduled_at
              : sentAt(campaign),
          )}
        />
      ))}
    </DataList>
  );
}

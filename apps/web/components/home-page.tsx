'use client';

import {
  Ban,
  Check,
  FlaskConical,
  Globe,
  KeyRound,
  LayoutTemplate,
  MailX,
  Plus,
  Send,
  Settings2,
  ShieldAlert,
  Upload,
  Users,
  Workflow,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { isMissing, useApi, type Session } from '../lib/api';
import {
  campaignResults,
  sendingState,
  type ContactSummary,
  type HomeDomain,
  type SendingPolicy,
} from '../lib/campaign-home';
import { campaignStatus, type Statistics } from '../lib/campaign-report';
import { nextCampaigns, type CampaignPage } from '../lib/campaign-root';
import { rateText, sinceSending } from './campaign-report-data';
import type { DeliverySettings } from './delivery-mode';
import { ActivityFeed } from './ds/activity-feed';
import { Badge, StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card, CardHeader, Tray, TrayHeader } from './ds/card';
import { LineChart } from './ds/chart';
import { DataList, DataListItem } from './ds/data-list';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { formatNumber } from './ds/motion';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Progress } from './ds/progress';
import { Select, SelectItem } from './ds/select';
import { Skeleton, SkeletonRow, SkeletonSwap, SkeletonTile } from './ds/skeleton';
import { StatTile } from './ds/stat-tile';
import { StatusDot } from './ds/status-dot';
import { TextLink } from './ds/text-link';
import { SendFromCode } from './home-code';
import {
  goesOut,
  greeting,
  lastCampaignSentence,
  lastSent,
  mailEvents,
  recentActivity,
  recentCampaigns,
  sentAt,
  volumeTiles,
  type Campaign,
  type DayVolume,
  type Fact,
  type MailEvent,
  type NamedAudit,
} from './home-summary';
import styles from './home.module.css';
import {
  useDays,
  useQuiet,
  useTestInbox,
  type ApiKey,
  type Listed,
} from './side-panel/sections/data';
import { clock, dayStart, when } from './side-panel/sections/numbers';
import { savedSetupReply, setupKey, setupSteps, type SetupStep } from './side-panel/setup';
import { useSetup } from './side-panel/use-setup';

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

function TestModeBanner({ settings }: { settings?: DeliverySettings }) {
  if (!settings || settings.delivery_mode === 'live') return null;
  const capture = settings.delivery_mode === 'capture';
  return (
    <Banner
      aria-label="Test mode"
      tone="amber"
      icon={<FlaskConical size={18} />}
      title={
        capture
          ? 'Test mode: emails are captured, not delivered'
          : `Test mode: every email goes to ${settings.redirect_to}`
      }
      action={
        <>
          {capture && (
            <Button size="sm" variant="outline" href="/test-inbox">
              Open test inbox
            </Button>
          )}
          <Button size="sm" variant="outline" href="/settings">
            Change delivery mode
          </Button>
        </>
      }
    >
      {capture
        ? 'Your contacts receive nothing. Read what would have been sent in the test inbox.'
        : 'Your contacts receive nothing until this environment is switched to live.'}
    </Banner>
  );
}

function SendingBanner({ state }: { state?: ReturnType<typeof sendingState> }) {
  if (!state || state.tone === 'active') return null;
  return (
    <section aria-label="Sending">
      <Banner tone={state.tone === 'failed' ? 'red' : 'amber'} title={state.label}>
        {state.text}
        {state.reason && ` Reason: ${state.reason}`}
      </Banner>
    </section>
  );
}

const stepNames: Record<SetupStep['id'], string> = {
  key: 'Create an API key',
  test: 'Send a test email',
  contacts: 'Import contacts',
  domain: 'Verify a domain',
};

function useSetupStrip(session: Session, writable: boolean) {
  const { setup } = useSetup(session, writable);
  const finished =
    savedSetupReply(setupKey(session.user.id, session.principal.environmentId)) === 'finished';
  const open = writable && !finished;
  const keys = useQuiet<ApiKey[]>(open ? 'api-keys' : undefined);
  const inbox = useTestInbox();
  const captured = inbox.data?.data.length;
  const emails = useQuiet<unknown[]>(open && captured === 0 ? 'emails' : undefined);
  const contacts = useQuiet<ContactSummary>(open ? 'contacts/summary' : undefined);
  const domains = useQuiet<HomeDomain[]>(open ? 'domains' : undefined);
  const pending =
    open &&
    [keys, inbox, contacts, domains, ...(captured === 0 ? [emails] : [])].some(
      (query) => query.isPending,
    );
  const steps =
    setup && keys.data && contacts.data && domains.data
      ? setupSteps({
          keys: keys.data.length,
          testEmails: captured || emails.data?.length || 0,
          contacts: contacts.data.total,
          domains: domains.data,
        })
      : undefined;
  return { setup, steps, pending };
}

function SetupStrip({ setup, steps }: Pick<ReturnType<typeof useSetupStrip>, 'setup' | 'steps'>) {
  if (!setup || !steps) return null;
  return (
    <Card role="region" aria-label="Finish setting up" className={styles.setup}>
      <div className={styles.setupTitle}>
        <h2>Finish setting up</h2>
        <p>
          {setup.done} of {setup.total} done
        </p>
      </div>
      <ol className={styles.steps}>
        {steps.map(({ id, text, done }) => (
          <li key={id} data-done={done} data-next={id === setup.next.id || undefined} title={text}>
            <span>
              {done ? <Check size={14} aria-hidden="true" /> : <i aria-hidden="true" />}
              <span className={styles.stepName}>{stepNames[id]}</span>
              <span className="visually-hidden">{done ? ' (done)' : ' (to do)'}</span>
            </span>
          </li>
        ))}
      </ol>
      <Button variant="outline" href={setup.next.href}>
        {setup.next.action}
      </Button>
    </Card>
  );
}

function Rate({ label, share, count }: { label: string; share: string; count?: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <strong>{share}</strong>
        {count !== undefined && <span>{formatNumber(count)}</span>}
      </dd>
    </div>
  );
}

function LastCampaign({ campaign }: { campaign: Campaign }) {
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
    <Tray role="region" aria-label="Last campaign" className={styles.hero}>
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
              share={rateText(counts.delivered, counts.sent)}
              count={counts.delivered}
            />
            <Rate
              label="Opened"
              share={rateText(counts.opened, counts.delivered)}
              count={counts.opened}
            />
            <Rate
              label="Clicked"
              share={rateText(counts.clicked, counts.delivered)}
              count={counts.clicked}
            />
            {!isMissing(query.error) && (
              <Rate
                label="Unsubscribed"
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

function FirstCampaign({ started, writable }: { started: boolean; writable: boolean }) {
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

const factIcons: Record<string, ReactNode> = {
  api_key: <KeyRound />,
  automation: <Workflow />,
  broadcast: <Send />,
  contact: <Users />,
  domain: <Globe />,
  'email.bounced': <MailX />,
  'email.complained': <ShieldAlert />,
  member: <Users />,
  suppression: <Ban />,
  template: <LayoutTemplate />,
};

function manyOf({ kind, text, times }: Fact) {
  if (times === 1) return text;
  if (kind === 'email.bounced') return `${times} emails bounced`;
  if (kind === 'email.complained') return `${times} marked as spam`;
  return `${text}, ${times} times`;
}

function Activity({
  groups,
  failed,
  onRetry,
}: {
  groups: ReturnType<typeof recentActivity>;
  failed: boolean;
  onRetry: () => void;
}) {
  return (
    <Card role="region" aria-label="Activity" className={styles.activity}>
      <CardHeader
        title="Activity"
        action={
          !failed && (
            <span className={styles.live}>
              <StatusDot tone="sage" />
              Live
            </span>
          )
        }
      />
      {failed ? (
        <EmptyState
          kind="failure"
          size="compact"
          action={
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          }
        />
      ) : groups.length ? (
        <ActivityFeed
          icons="tile"
          className={styles.feed}
          groups={groups.map(({ label, items }) => ({
            label,
            items: items.map((fact) => ({
              id: fact.id,
              icon: factIcons[fact.kind] ?? <Settings2 />,
              text: (
                <>
                  <strong>{manyOf(fact)}</strong>
                  {fact.detail && <span>{fact.detail}</span>}
                </>
              ),
              time: clock(new Date(fact.created_at)),
              dateTime: fact.created_at,
              failed: fact.failed,
              href: fact.href,
            })),
          }))}
        />
      ) : (
        <EmptyState size="compact" picture={<EmptyPicture name="events" />}>
          What you and your team do, and what happens to your emails, appears here.
        </EmptyState>
      )}
    </Card>
  );
}

function detailOf(campaign: Campaign) {
  if (campaign.status === 'scheduled')
    return campaign.scheduled_at ? goesOut(campaign.scheduled_at, new Date()) : 'Scheduled';
  if (campaign.status === 'draft') return 'Not sent yet';
  return campaignResults(campaign);
}

function RecentCampaigns({ campaigns }: { campaigns: Campaign[] }) {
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

function HomeSkeleton() {
  return (
    <div className={styles.blocks}>
      <div className={styles.tiles}>
        {[0, 1, 2, 3].map((tile) => (
          <div key={tile} className={styles.tilePlace}>
            <SkeletonTile />
          </div>
        ))}
      </div>
      <div className={styles.grid}>
        <Card className={styles.hero}>
          <Skeleton shape="text" width="40%" />
          <Skeleton height={428} width="100%" className={styles.plot} />
        </Card>
        <Card className={styles.activity}>
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <SkeletonRow key={row} columns={2} />
          ))}
        </Card>
        <Card className={styles.recent}>
          {[0, 1, 2, 3].map((row) => (
            <SkeletonRow key={row} columns={3} />
          ))}
        </Card>
        <Card className={styles.code}>
          <Skeleton height={220} width="100%" />
        </Card>
      </div>
    </div>
  );
}

const periods = [7, 14, 30];
const longestPeriod = Math.max(...periods);
const newestSent =
  'platform/broadcasts?status=queued,waiting,sent&sort=date&limit=10&include=results';
const newestWritten =
  'platform/broadcasts?status=draft,queued,waiting,sent,canceled&limit=6&include=results';

export function HomePage({ session }: { session: Session }) {
  const now = new Date();
  const [days, setDays] = useState(14);
  const writable = session.principal.role !== 'viewer';
  const settings = useApi<DeliverySettings>('platform/settings');
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  const domains = useApi<HomeDomain[]>('domains', 30000);
  const sent = useApi<CampaignPage>(newestSent, 15000);
  const written = useApi<CampaignPage>(newestWritten, 15000);
  const upcoming = useQuiet<CampaignPage>(nextCampaigns(3), 30);
  const volume = useDays(dayStart(now, longestPeriod * 2 - 1));
  const audit = useQuiet<Listed<NamedAudit>>('platform/audit-logs?limit=50', 30);
  const mail = useQuiet<Listed<MailEvent>>(
    `platform/activity?limit=50&types=${mailEvents.join(',')}`,
    30,
  );
  const strip = useSetupStrip(session, writable);

  const loading =
    strip.pending ||
    [settings, policy, domains, sent, written, upcoming, volume, audit, mail].some(
      (query) => query.isPending,
    );
  const campaigns = [sent, written, upcoming];
  const campaignError = campaigns.find((query) => !query.data)?.error;
  const hero = lastSent(sent.data?.data ?? []);
  const failed = [policy, domains, volume, ...(hero ? campaigns : [])].filter(
    (query) => query.error && !isMissing(query.error),
  );
  const recent = recentCampaigns(upcoming.data?.data ?? [], written.data?.data ?? [], hero);
  const state = policy.data && domains.data ? sendingState(policy.data, domains.data) : undefined;
  const askedInStrip = strip.setup !== null && state?.label === 'Domain needed';
  return (
    <PageBody className={styles.page}>
      <PageHeader
        title={greeting(session.user.name, now)}
        description={
          sent.data
            ? lastCampaignSentence(hero, now)
            : sent.error
              ? 'Your campaigns, your contacts and what to do next.'
              : '\u00a0'
        }
        controls={
          <>
            {!isMissing(volume.error) && (
              <Select
                aria-label="Period"
                value={String(days)}
                onValueChange={(value) => setDays(Number(value))}
                className={styles.period}
              >
                {periods.map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    Last {value} days
                  </SelectItem>
                ))}
              </Select>
            )}
          </>
        }
        actions={
          writable
            ? [
                {
                  label: 'Import contacts',
                  icon: <Upload size={16} aria-hidden="true" />,
                  href: '/audience/contacts?import=1',
                },
              ]
            : []
        }
        primary={
          writable
            ? {
                label: 'New campaign',
                icon: <Plus size={16} aria-hidden="true" />,
                href: '/broadcasts?create=1',
              }
            : undefined
        }
      />
      <SkeletonSwap
        loading={loading}
        label="Loading Home"
        skeleton={<HomeSkeleton />}
        className={styles.box}
      >
        <div className={styles.blocks}>
          <TestModeBanner settings={settings.data} />
          <SendingBanner state={askedInStrip ? undefined : state} />
          {failed.length > 0 && (
            <Banner
              tone="red"
              title="Part of this page could not load"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => failed.forEach((query) => void query.refetch())}
                >
                  Try again
                </Button>
              }
            >
              {failed[0]!.error?.message}
            </Banner>
          )}
          <SetupStrip setup={strip.setup} steps={strip.steps} />
          {volume.data && (
            <div role="group" aria-label={`Emails, last ${days} days`} className={styles.tiles}>
              {volumeTiles(volume.data.data as DayVolume[], now, days).map((tile) => (
                <StatTile key={tile.label} {...tile} />
              ))}
            </div>
          )}
          <div className={styles.grid} data-alone={recent.length === 0 || undefined}>
            {hero ? (
              <LastCampaign key={hero.id} campaign={hero} />
            ) : !campaignError ? (
              <FirstCampaign started={recent.length > 0} writable={writable} />
            ) : (
              <Card
                role="region"
                aria-label="Last campaign"
                className={`${styles.hero} ${styles.first}`}
              >
                <EmptyState
                  kind="failure"
                  title="We could not load your campaigns"
                  action={
                    <Button
                      variant="outline"
                      onClick={() => campaigns.forEach((query) => void query.refetch())}
                    >
                      Try again
                    </Button>
                  }
                >
                  {campaignError.message}
                </EmptyState>
              </Card>
            )}
            {recent.length > 0 && <RecentCampaigns campaigns={recent} />}
            <Activity
              groups={recentActivity(audit.data?.data ?? [], mail.data?.data ?? [], now, 8)}
              failed={audit.error !== null && !audit.data}
              onRetry={() => void audit.refetch()}
            />
            <SendFromCode
              keys={writable}
              domain={
                domains.data?.find(({ status, sending }) => status === 'verified' && sending)?.name
              }
              className={styles.code}
            />
          </div>
        </div>
      </SkeletonSwap>
    </PageBody>
  );
}

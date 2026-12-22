'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { Inbox, Mail, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import { modes, type DeliverySettings } from '../delivery-mode';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import { Card } from '../ds/card';
import { counts } from '../ds/chart';
import { DataListItem } from '../ds/data-list';
import { SectionCard, type SectionCardProps } from '../ds/page-layout';
import { Progress } from '../ds/progress';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import styles from './cards.module.css';
import { isReady, usedOf, type Domain, type NextStep, type SendingPolicy } from './state';

export function Current<T>({
  title,
  missing = title,
  query,
  lines = 3,
  children,
  ...rest
}: Omit<SectionCardProps, 'children' | 'title'> & {
  title: string;
  missing?: string;
  query: UseQueryResult<T>;
  lines?: number;
  children: (data: T) => ReactNode;
}) {
  return (
    <SectionCard {...rest} title={title} role="region" aria-label={title}>
      {query.error ? (
        <div className={styles.missing} role="alert">
          <p>{missing} unavailable. Try again to check the current state.</p>
          <Button size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={lines} />}>
          {query.data !== undefined && children(query.data)}
        </SkeletonSwap>
      )}
    </SectionCard>
  );
}

const access = {
  approved: { tone: 'sage', label: 'Approved', text: 'Your organization may send real email.' },
  suspended: {
    tone: 'red',
    label: 'Sending paused',
    text: 'The people who run this server paused it. Emails wait on hold.',
  },
  pending_review: {
    tone: 'amber',
    label: 'Awaiting review',
    text: 'The people who run this server have to allow it first. Emails wait on hold.',
  },
} as const;

export function AccessCard({
  query,
  settings,
}: {
  query: UseQueryResult<SendingPolicy>;
  settings?: DeliverySettings;
}) {
  const mode = settings && settings.delivery_mode !== 'live' && modes[settings.delivery_mode];
  return (
    <Current title="Sending access" missing="Sending policy" query={query}>
      {({ state }) => (
        <div className={styles.fact}>
          <span className={styles.pills}>
            <StatusPill tone={access[state].tone}>{access[state].label}</StatusPill>
            {mode && <StatusPill tone={mode.tone}>{mode.label}</StatusPill>}
          </span>
          <p>{mode ? mode.help : access[state].text}</p>
          {settings && (
            <TextLink href="/settings/sending" arrow>
              Delivery mode
            </TextLink>
          )}
        </div>
      )}
    </Current>
  );
}

export function AllowanceCard({ query }: { query: UseQueryResult<SendingPolicy> }) {
  return (
    <Current title="Recipient allowance" query={query}>
      {(policy) => {
        const used = usedOf(policy);
        return (
          <div className={styles.fact}>
            <p className={styles.value}>
              <strong>{counts.full(Math.max(0, policy.daily_limit - used))}</strong> available of{' '}
              {counts.full(policy.daily_limit)}
            </p>
            <Progress
              label="Recipient allowance used"
              tone="quota"
              size="sm"
              value={used}
              max={policy.daily_limit}
            />
            <p>
              {counts.full(policy.usage.sent_24h)} used in 24 hours ·{' '}
              {counts.full(policy.usage.reserved)} reserved, across all environments. Up to{' '}
              {counts.full(policy.per_minute_limit)} a minute.
            </p>
          </div>
        );
      }}
    </Current>
  );
}

export function ReadinessCard({
  query,
  production,
  environmentName,
}: {
  query: UseQueryResult<Domain[]>;
  production: boolean;
  environmentName: string;
}) {
  return (
    <Current title="Sender readiness" query={query}>
      {(domains) => {
        const sending = domains.filter((domain) => domain.sending);
        const blocked = sending.filter((domain) => !isReady(domain));
        return (
          <div className={styles.fact}>
            <p className={styles.value}>
              <strong>{counts.full(sending.length - blocked.length)}</strong> of{' '}
              {counts.full(sending.length)} sending domains{' '}
              {production ? 'ready' : `pass ${environmentName} checks`}
            </p>
            <p>
              {!domains.length
                ? 'Add a sending domain, then publish its DNS records.'
                : blocked.length
                  ? 'Emails from a domain that is not ready are refused or wait on hold.'
                  : production
                    ? 'Their DNS records and sending routes are in order.'
                    : 'Production checks more than this environment does.'}
            </p>
            {blocked.length === 1 ? (
              <TextLink href={`/domains/${blocked[0]!.id}`} arrow>
                Open {blocked[0]!.name}
              </TextLink>
            ) : (
              <TextLink href="/domains" arrow>
                Open domains
              </TextLink>
            )}
          </div>
        );
      }}
    </Current>
  );
}

export function Shortcuts({ builds }: { builds: boolean }) {
  return (
    <SectionCard title="Keep building">
      <ul className={styles.rows}>
        <DataListItem
          href="/workflows"
          leading={<Workflow />}
          title="Workflows"
          detail={builds ? 'Design and test a journey' : 'Explore your journeys'}
        />
        <DataListItem
          href="/inbound"
          leading={<Mail />}
          title="Received email"
          detail="Email sent to your domains"
        />
        <DataListItem
          href="/subscribers"
          leading={<Inbox />}
          title="In-app Inbox"
          detail="What a subscriber sees"
        />
      </ul>
    </SectionCard>
  );
}

export function NextStepCard({
  step,
  title,
  text,
}: {
  step?: NextStep;
  title: string;
  text: string;
}) {
  return (
    <Card
      role="region"
      aria-label={step?.attention ? 'Action required' : 'Recommended next step'}
      className={styles.next}
    >
      <div>
        {step?.attention && <StatusPill tone="amber">Action required</StatusPill>}
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {step && (
        <Button variant={step.attention ? 'primary' : 'outline'} href={step.href}>
          {step.label}
        </Button>
      )}
    </Card>
  );
}

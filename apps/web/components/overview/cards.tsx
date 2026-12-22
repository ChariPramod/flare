'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { Check, CircleCheck, Inbox, Mail, Workflow } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { date } from '../../lib/api';
import { deliveryLabel } from '../../lib/email-status';
import { StatusPill, type Tone } from '../ds/badge';
import { Button } from '../ds/button';
import { Card, CardHeader } from '../ds/card';
import { counts } from '../ds/chart';
import { DataListItem } from '../ds/data-list';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { SectionCard, type SectionCardProps } from '../ds/page-layout';
import { Progress } from '../ds/progress';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { Figures } from '../monitoring/parts';
import styles from './cards.module.css';
import {
  isReady,
  needsAttention,
  usedOf,
  type Domain,
  type Email,
  type FirstStep,
  type NextStep,
  type SendingPolicy,
} from './state';

const tones: Record<string, Tone> = {
  delivered: 'sage',
  sent: 'blue',
  held: 'amber',
  delivery_delayed: 'amber',
  failed: 'red',
  bounced: 'red',
  complained: 'red',
  suppressed: 'red',
};
const pill = (status: string) => {
  const label = deliveryLabel(status);
  return (
    <StatusPill tone={tones[status] ?? 'neutral'}>
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </StatusPill>
  );
};

function Current<T>({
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
  approved: {
    tone: 'sage',
    label: 'Approved',
    text: 'Organization approved. Delivery still depends on sender readiness and available capacity.',
  },
  suspended: {
    tone: 'red',
    label: 'Sending paused',
    text: 'Real outbound sending is paused. Contact your platform operator for review.',
  },
  pending_review: {
    tone: 'amber',
    label: 'Awaiting review',
    text: 'A platform operator must approve real outbound sending. Domain verification does not grant approval.',
  },
} as const;

export function AccessCard({ query }: { query: UseQueryResult<SendingPolicy> }) {
  return (
    <Current title="Sending access" missing="Sending policy" query={query}>
      {({ state }) => (
        <div className={styles.fact}>
          <StatusPill tone={access[state].tone}>{access[state].label}</StatusPill>
          <p>{access[state].text}</p>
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
      {(domains) => (
        <div className={styles.fact}>
          <p className={styles.value}>
            <strong>{counts.full(domains.filter(isReady).length)}</strong> of{' '}
            {counts.full(domains.filter(({ sending }) => sending).length)} sending domains{' '}
            {production ? 'ready' : `pass ${environmentName} checks`}
          </p>
          <p>
            {!domains.length
              ? 'Add a sending domain to begin ownership and transport verification.'
              : production
                ? `Readiness for ${environmentName} from configured routes and current evidence.`
                : `${environmentName} checks are limited. They do not establish Production readiness or verify real-world delivery.`}
          </p>
          <TextLink href="/domains" arrow>
            Review domains
          </TextLink>
        </div>
      )}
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

export function FirstStepsCard({ steps }: { steps: FirstStep[] }) {
  const done = steps.filter((step) => step.done).length;
  const current = steps.findIndex((step) => !step.done);
  return (
    <Card role="region" aria-label="First steps" className={styles.first}>
      <CardHeader
        title="First steps"
        description="Three steps to your first email from code."
        action={
          <span className={styles.progress}>
            {done} of {steps.length} done
          </span>
        }
      />
      <ol className={styles.steps}>
        {steps.map((step, index) => (
          <li key={step.title} data-done={step.done || undefined}>
            <span className={styles.mark} aria-hidden="true">
              {step.done ? <Check size={14} /> : index + 1}
            </span>
            <span className={styles.words}>
              <strong>
                {step.title}
                {step.done && <span className="visually-hidden"> (done)</span>}
              </strong>
              <span>{step.description}</span>
            </span>
            {!step.done && (
              <Button
                size="sm"
                variant={index === current ? 'primary' : 'outline'}
                href={step.href}
              >
                {step.action}
              </Button>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}

const shownRows = 5;
const kinds = [
  ['all', 'All'],
  ['held', 'On hold'],
  ['failed', 'Failed'],
] as const;

export function AttentionCard({ query }: { query: UseQueryResult<Email[]> }) {
  const [filter, setFilter] = useState<(typeof kinds)[number][0]>('all');
  return (
    <Current
      title="Needs attention"
      missing="Recent emails"
      description="Latest 100 emails · selected environment"
      query={query}
      lines={6}
      action={
        <TextLink href="/emails" arrow>
          All emails
        </TextLink>
      }
    >
      {(emails) => {
        const all = emails.filter(needsAttention);
        const matching = all.filter(({ status }) => filter === 'all' || status === filter);
        return (
          <>
            {all.length > 0 && (
              <FilterChips label="Filter emails needing attention">
                {kinds.map(([value, label]) => (
                  <FilterChip
                    key={value}
                    selected={filter === value}
                    onSelectedChange={() => setFilter(value)}
                    count={
                      value === 'all'
                        ? all.length
                        : all.filter(({ status }) => status === value).length
                    }
                  >
                    {label}
                  </FilterChip>
                ))}
              </FilterChips>
            )}
            {matching.length ? (
              <>
                <ul className={styles.rows}>
                  {matching.slice(0, shownRows).map((email) => (
                    <DataListItem
                      key={email.id}
                      href={`/emails/${email.id}`}
                      title={email.subject || '(No subject)'}
                      detail={[
                        email.status === 'held' &&
                          `Held: ${email.hold_reason?.replaceAll('_', ' ') ?? 'review delivery details'}`,
                        date(email.created_at),
                        email.next_attempt_at && `Next attempt ${date(email.next_attempt_at)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      status={pill(email.status)}
                    />
                  ))}
                </ul>
                {matching.some(({ status }) => status === 'failed') && (
                  <p className={styles.advice}>
                    Review delivery details before retrying; provider acceptance may be uncertain.
                  </p>
                )}
                <p className={styles.listNote}>
                  <span>
                    Showing {Math.min(shownRows, matching.length)} of {matching.length} in this list
                  </span>
                  <TextLink href="/emails">View all emails</TextLink>
                </p>
              </>
            ) : (
              <EmptyState
                size="compact"
                icon={emails.length ? <CircleCheck /> : <Mail />}
                title={
                  all.length
                    ? `No ${filter === 'held' ? 'held' : 'failed'} emails in this list`
                    : emails.length
                      ? 'No held or failed emails in this list'
                      : 'Your first message starts here'
                }
              >
                {emails.length
                  ? 'Open all emails for individual delivery status. Provider acceptance is separate from recipient delivery.'
                  : 'Set up a sender, then submit an email or trigger a workflow to see its progress.'}
              </EmptyState>
            )}
          </>
        );
      }}
    </Current>
  );
}

export function RecentCard({
  query,
  writable,
  environmentName,
}: {
  query: UseQueryResult<Email[]>;
  writable: boolean;
  environmentName: string;
}) {
  return (
    <Current
      title="Recent emails"
      description={`The latest sent from ${environmentName}. Open one to follow its recipients.`}
      query={query}
      lines={8}
      action={
        <TextLink href="/emails" arrow>
          View emails
        </TextLink>
      }
      note="Provider accepted means the transport accepted the message. Delivered requires a recipient delivery event."
    >
      {(emails) =>
        emails.length ? (
          <ul className={styles.rows}>
            {emails.slice(0, shownRows).map((email) => (
              <DataListItem
                key={email.id}
                href={`/emails/${email.id}`}
                title={email.subject || '(No subject)'}
                detail={date(email.created_at)}
                status={pill(email.status)}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            size="compact"
            picture={<EmptyPicture name="events" />}
            title="No email submissions yet"
            action={
              writable && (
                <Button size="sm" href="/emails">
                  Send an email
                </Button>
              )
            }
          >
            {writable
              ? 'Send an email or test an email workflow to see its progress here.'
              : 'Submitted emails will appear here with their latest status.'}
          </EmptyState>
        )
      }
    </Current>
  );
}

export function FeedbackCard({ query }: { query: UseQueryResult<SendingPolicy> }) {
  return (
    <Current
      title="Recipient feedback"
      description="Whole organization, last 24 hours."
      query={query}
      lines={5}
    >
      {({ feedback }) => (
        <div className={styles.fact}>
          <Figures
            rows={[
              { name: 'Recipients in window', value: counts.full(feedback.recipients_24h) },
              { name: 'Hard bounces', value: counts.full(feedback.hard_bounces) },
              { name: 'Complaints', value: counts.full(feedback.complaints) },
              { name: 'Unknown bounce outcomes', value: counts.full(feedback.unknown) },
            ]}
          />
          <p>
            Feedback depends on authenticated provider callbacks. No recorded feedback is not proof
            of delivery.
          </p>
        </div>
      )}
    </Current>
  );
}

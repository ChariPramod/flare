'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { CircleCheck, Mail } from 'lucide-react';
import { useState } from 'react';
import { date } from '../../lib/api';
import { deliveryLabel } from '../../lib/email-status';
import { holdReason } from '../../lib/hold-reasons';
import { StatusPill, type Tone } from '../ds/badge';
import { Button } from '../ds/button';
import { DataListItem } from '../ds/data-list';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { TextLink } from '../ds/text-link';
import { emailsHref } from '../operations/links';
import { Current } from './cards';
import styles from './cards.module.css';
import { attentionStatuses, needsAttention, type Email } from './state';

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
const pill = (status: string) => (
  <StatusPill tone={tones[status] ?? 'neutral'}>{deliveryLabel(status)}</StatusPill>
);
const shownRows = 5;

export function AttentionCard({ query }: { query: UseQueryResult<Email[]> }) {
  const [filter, setFilter] = useState('');
  return (
    <Current
      title="Needs attention"
      missing="Recent emails"
      description="Emails of the latest 100 that did not arrive or were reported as spam."
      data-tour="overview-attention"
      query={query}
      lines={6}
    >
      {(emails) => {
        const all = emails.filter(needsAttention);
        const kinds = attentionStatuses.filter((kind) => all.some(({ status }) => status === kind));
        const chosen = kinds.includes(filter) ? filter : '';
        const matching = all.filter(({ status }) => !chosen || status === chosen);
        if (!matching.length)
          return (
            <EmptyState
              size="compact"
              icon={emails.length ? <CircleCheck /> : <Mail />}
              title={emails.length ? 'Nothing here needs you' : 'Your first message starts here'}
            >
              {emails.length
                ? 'None of the latest 100 emails is on hold, failed, bounced or reported as spam.'
                : 'Emails that wait, fail or bounce show up here, with the reason.'}
            </EmptyState>
          );
        return (
          <>
            {kinds.length > 1 && (
              <FilterChips label="Filter emails needing attention">
                {['', ...kinds].map((kind) => (
                  <FilterChip
                    key={kind}
                    selected={chosen === kind}
                    onSelectedChange={() => setFilter(kind)}
                    count={all.filter(({ status }) => !kind || status === kind).length}
                  >
                    {kind ? deliveryLabel(kind) : 'All'}
                  </FilterChip>
                ))}
              </FilterChips>
            )}
            <ul className={styles.rows}>
              {matching.slice(0, shownRows).map((email) => (
                <DataListItem
                  key={email.id}
                  href={`/emails/${email.id}`}
                  title={email.subject || '(No subject)'}
                  detail={[
                    email.hold_reason && holdReason(email.hold_reason).short,
                    date(email.created_at),
                    email.status === 'held' &&
                      email.next_attempt_at &&
                      `Next try ${date(email.next_attempt_at)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  status={pill(email.status)}
                />
              ))}
            </ul>
            <p className={styles.listNote}>
              <span>
                Showing {Math.min(shownRows, matching.length)} of {matching.length} in this list
              </span>
              <TextLink href={emailsHref({ status: chosen || kinds.join(',') })} arrow>
                See them all
              </TextLink>
            </p>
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
          All emails
        </TextLink>
      }
      note="Sent means the next mail server took it. Delivered means the recipient’s server confirmed it."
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
            title="No emails yet"
            action={
              writable && (
                <Button size="sm" href="/emails">
                  Send one from here
                </Button>
              )
            }
          >
            {writable
              ? 'Every email your code sends shows up here with its status.'
              : 'Emails will show up here with their status.'}
          </EmptyState>
        )
      }
    </Current>
  );
}

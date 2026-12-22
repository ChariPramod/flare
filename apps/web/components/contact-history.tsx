'use client';

import { date, useApi } from '../lib/api';
import { deliveryLabel } from '../lib/email-status';
import { day, RetryBanner } from './audience-parts';
import styles from './contact-detail.module.css';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { EventTimeline, TimelineEvent } from './ds/event-timeline';
import { SectionCard } from './ds/page-layout';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import type { DotTone } from './ds/status-dot';
import { TextLink } from './ds/text-link';

type Sent = {
  id: string;
  subject: string;
  created_at: string;
  broadcast_id: string | null;
  campaign: string | null;
  automated: boolean;
  status: string;
  sent_at?: string | null;
  delivered_at?: string | null;
  opened_at: string | null;
  clicked_at: string | null;
  bounced_at?: string | null;
  complained_at?: string | null;
};

const activityLimit = 50;

function outcome(email: Sent): { tone: DotTone; text: string; at?: string | null } {
  if (email.complained_at) return { tone: 'red', text: 'Marked as spam', at: email.complained_at };
  if (email.bounced_at) return { tone: 'red', text: 'Bounced', at: email.bounced_at };
  if (email.clicked_at) return { tone: 'sage', text: 'Clicked', at: email.clicked_at };
  if (email.opened_at) return { tone: 'sage', text: 'Opened', at: email.opened_at };
  const label = deliveryLabel(email.status);
  const text = label.charAt(0).toUpperCase() + label.slice(1);
  if (['failed', 'bounced', 'complained', 'suppressed', 'rejected'].includes(email.status))
    return { tone: 'red', text };
  if (['held', 'delivery_delayed'].includes(email.status)) return { tone: 'amber', text };
  return {
    tone: email.status === 'delivered' ? 'blue' : 'faint',
    text,
    at: email.status === 'delivered' ? email.delivered_at : undefined,
  };
}

export function ContactHistory({ id }: { id: string }) {
  const query = useApi<Sent[]>(`contacts/${id}/activity`);
  const emails = query.data;
  return (
    <SectionCard
      title="What this person received"
      note={
        emails && emails.length >= activityLimit
          ? `The latest ${activityLimit} emails are shown.`
          : undefined
      }
    >
      {query.isError && (
        <RetryBanner error={query.error} retry={() => void query.refetch()}>
          The history did not load
        </RetryBanner>
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the history"
        skeleton={
          <>
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
          </>
        }
      >
        {emails &&
          (emails.length ? (
            <EventTimeline aria-label="Emails to this contact">
              {emails.map((email) => {
                const { tone, text, at } = outcome(email);
                return (
                  <TimelineEvent
                    key={email.id}
                    tone={tone}
                    name={
                      <TextLink variant="quiet" href={`/emails/${email.id}`}>
                        {email.subject || 'No subject'}
                      </TextLink>
                    }
                    detail={
                      <span className={styles.event}>
                        <span>
                          {text}
                          {at ? ` ${date(at)}` : ''}
                        </span>
                        {email.broadcast_id ? (
                          <TextLink variant="quiet" href={`/broadcasts/${email.broadcast_id}`}>
                            {email.campaign || 'Campaign'}
                          </TextLink>
                        ) : (
                          <span>{email.automated ? 'Automation' : 'Single email'}</span>
                        )}
                      </span>
                    }
                    time={day(email.created_at)}
                    dateTime={email.created_at}
                    exactTime={date(email.created_at)}
                  />
                );
              })}
            </EventTimeline>
          ) : (
            <EmptyState
              size="compact"
              picture={<EmptyPicture name="events" />}
              title="Nothing sent yet"
            >
              Emails to this person show up here, with what happened to each one.
            </EmptyState>
          ))}
      </SkeletonSwap>
    </SectionCard>
  );
}

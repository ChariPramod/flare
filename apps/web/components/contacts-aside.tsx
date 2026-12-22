'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { useId, type ReactNode } from 'react';
import type { ContactSummary } from '../lib/campaign-home';
import { statusLabels, type ContactStatus } from '../lib/contacts';
import { people, RetryBanner } from './audience-parts';
import type { ContactList } from './contact-import';
import styles from './contacts-aside.module.css';
import { Card } from './ds/card';
import { AnimatedNumber, formatNumber } from './ds/motion';
import { SectionCard } from './ds/page-layout';
import { Skeleton, SkeletonSwap } from './ds/skeleton';
import { StatusDot, type DotTone } from './ds/status-dot';
import { TextLink } from './ds/text-link';

const shownLists = 5;
const shares: { status: ContactStatus; tone: DotTone }[] = [
  { status: 'subscribed', tone: 'sage' },
  { status: 'unsubscribed', tone: 'faint' },
  { status: 'blocked', tone: 'red' },
];

function Lines({ children }: { children: ReactNode }) {
  return <ul className={styles.lines}>{children}</ul>;
}
function Line({ tone, value, children }: { tone: DotTone; value: number; children: ReactNode }) {
  return (
    <li>
      <StatusDot tone={tone} />
      <span>{children}</span>
      <b>{formatNumber(value)}</b>
    </li>
  );
}

function Waiting({ rows }: { rows: number }) {
  return (
    <span className={styles.waiting}>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} shape="text" width={index % 2 ? '72%' : '100%'} />
      ))}
    </span>
  );
}

export function ContactsAside({
  summary,
  lists,
}: {
  summary: UseQueryResult<ContactSummary>;
  lists: UseQueryResult<ContactList[]>;
}) {
  const reachId = useId();
  const counts = summary.data;
  const ranked = lists.data?.toSorted((one, other) => other.contact_count - one.contact_count);
  const most = ranked?.[0]?.contact_count || 1;
  return (
    <>
      {summary.isError && !counts ? (
        <RetryBanner error={summary.error} retry={() => void summary.refetch()}>
          The totals did not load
        </RetryBanner>
      ) : (
        <Card role="group" aria-labelledby={reachId} className={styles.reach}>
          <h3 id={reachId}>People who get your email</h3>
          <SkeletonSwap loading={!counts} skeleton={<Waiting rows={3} />}>
            {counts && (
              <>
                <p className={styles.number}>
                  <AnimatedNumber value={counts.subscribed} motion="change" />
                </p>
                <p className={styles.heading}>Last 30 days</p>
                <Lines>
                  <Line tone="sage" value={counts.added_30d}>
                    Joined
                  </Line>
                  <Line tone="faint" value={counts.unsubscribed_30d}>
                    Unsubscribed
                  </Line>
                </Lines>
              </>
            )}
          </SkeletonSwap>
        </Card>
      )}
      <SectionCard
        title="Lists"
        action={
          ranked && ranked.length > shownLists ? (
            <TextLink href="/audience/lists" variant="quiet">
              All {ranked.length}
            </TextLink>
          ) : undefined
        }
      >
        {lists.isError && !ranked ? (
          <RetryBanner error={lists.error} retry={() => void lists.refetch()}>
            Your lists did not load
          </RetryBanner>
        ) : (
          <SkeletonSwap loading={!ranked} skeleton={<Waiting rows={4} />}>
            {ranked?.length === 0 ? (
              <p className={styles.quiet}>
                No lists yet. An import can make one, or{' '}
                <TextLink href="/audience/lists">create a list</TextLink>.
              </p>
            ) : (
              <ul className={styles.bars}>
                {ranked?.slice(0, shownLists).map(({ id, name, contact_count }) => (
                  <li key={id}>
                    <TextLink
                      href={`/audience/contacts?list_id=${id}`}
                      variant="quiet"
                      className={styles.listName}
                    >
                      {name}
                    </TextLink>
                    <b>{formatNumber(contact_count)}</b>
                    <i aria-hidden="true">
                      <u style={{ width: `${(contact_count / most) * 100}%` }} />
                    </i>
                  </li>
                ))}
              </ul>
            )}
          </SkeletonSwap>
        )}
      </SectionCard>
      {!(summary.isError && !counts) && (
        <SectionCard
          title="Consent"
          action={counts && <span className={styles.total}>{people(counts.total)}</span>}
        >
          <SkeletonSwap loading={!counts} skeleton={<Waiting rows={4} />}>
            {counts && (
              <>
                <span className={styles.share} aria-hidden="true">
                  {shares
                    .filter(({ status }) => counts[status] > 0)
                    .map(({ status, tone }) => (
                      <i key={status} data-tone={tone} style={{ flexGrow: counts[status] }} />
                    ))}
                </span>
                <Lines>
                  {shares.map(({ status, tone }) => (
                    <Line key={status} tone={tone} value={counts[status]}>
                      {statusLabels[status]}
                    </Line>
                  ))}
                </Lines>
              </>
            )}
          </SkeletonSwap>
        </SectionCard>
      )}
    </>
  );
}

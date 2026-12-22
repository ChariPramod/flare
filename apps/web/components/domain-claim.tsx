'use client';
import { date, useAction, useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { SectionCard } from './ds/page-layout';
import { ProblemBanner, Quiet } from './sending-parts';
import styles from './sending.module.css';

type Claim = {
  name: string;
  status: string;
  record: { type: string; name: string; value: string };
  blocked_reason: string | null;
  failure_reason: string | null;
  expires_at: string;
};
const open = ['pending', 'blocked'];
const waits: Record<string, string> = {
  pending_scheduled_emails:
    'The other organization still has emails waiting to leave from this domain. Check again when they are gone.',
  recent_owner_activity:
    'The other organization sent from this domain in the last 24 hours. Check again after a day without its emails.',
  grace_period:
    'The other organization verified this domain less than 72 hours ago. Check again after that.',
};

export function DomainClaim({
  id,
  name,
  held,
  writable,
}: {
  id: string;
  name: string;
  held: boolean;
  writable: boolean;
}) {
  const query = useApi<Claim>(`platform/domains/${id}/claim`);
  const start = useAction('platform/domains/claim', 'POST', false, {
    successMessage: 'Claim started',
  });
  const check = useAction<Claim>(`platform/domains/${id}/claim/verify`, 'POST', false, {
    successMessage: false,
  });
  const claim = query.data;
  if (!claim || !open.includes(claim.status)) {
    const ended = claim && claim.status !== 'completed';
    if (query.isPending || (!ended && !held)) return null;
    return (
      <Banner
        tone="amber"
        title={ended ? 'The claim ended' : 'Another organization already verified this domain'}
        action={
          writable && (
            <Button
              size="sm"
              variant="outline"
              loading={start.isPending}
              onClick={() => start.mutate({ name })}
            >
              {ended ? 'Start again' : 'Claim the domain'}
            </Button>
          )
        }
      >
        {start.error
          ? start.error.message
          : ended
            ? 'It was not finished in time, or someone else proved that the domain is theirs.'
            : 'If it is yours, prove it with one DNS record and Flare moves it to your organization.'}
      </Banner>
    );
  }
  const blocked = claim.status === 'blocked';
  return (
    <SectionCard
      title={blocked ? 'Your proof is in place' : `Prove that ${name} is yours`}
      description={
        blocked
          ? waits[claim.blocked_reason ?? '']
          : 'Another organization verified this domain first. Publish this record, then check. Flare then moves the domain to your organization.'
      }
      role="region"
      aria-label="Domain claim"
      action={
        writable && (
          <Button
            size="sm"
            variant="primary"
            loading={check.isPending}
            onClick={() => check.mutate({})}
          >
            Check now
          </Button>
        )
      }
    >
      <div className={styles.fields}>
        {!blocked && (
          <KeyValueList>
            <KeyValue label="Type">{claim.record.type}</KeyValue>
            <KeyValue label="Name" mono copy={claim.record.name}>
              {claim.record.name}
            </KeyValue>
            <KeyValue label="Value" mono copy={claim.record.value}>
              {claim.record.value}
            </KeyValue>
          </KeyValueList>
        )}
        <ProblemBanner title="The check did not finish" error={check.error} />
        {claim.failure_reason && !blocked && (
          <Banner tone="amber" title="Not found yet">
            {claim.failure_reason}
          </Banner>
        )}
        <Quiet>The claim ends on {date(claim.expires_at)} if it is not finished.</Quiet>
      </div>
    </SectionCard>
  );
}

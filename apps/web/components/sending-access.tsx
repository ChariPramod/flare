'use client';
import { useApi } from '../lib/api';
import { StatusPill, type Tone } from './ds/badge';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { formatNumber } from './ds/motion';
import { Progress } from './ds/progress';
import { Quiet, words } from './sending-parts';
import styles from './sending.module.css';

type SendingPolicy = {
  state: 'pending_review' | 'approved' | 'suspended';
  revision: number;
  daily_limit: number;
  per_minute_limit: number;
  suspension_reason?: string | null;
  usage: { reserved: number; sent_24h: number };
  feedback?: {
    recipients_24h?: number;
    hard_bounces?: number;
    complaints?: number;
    unknown?: number;
  };
};
const tones: Record<SendingPolicy['state'], Tone> = {
  approved: 'sage',
  pending_review: 'amber',
  suspended: 'red',
};
const meanings: Record<SendingPolicy['state'], string> = {
  approved: 'Your organization is approved for sending within its reviewed limits.',
  suspended: 'Sending is paused. Contact your platform operator to review the restriction.',
  pending_review:
    'Real sending requires platform review. Sandbox submission may remain available where configured.',
};

function Facts({ label, items }: { label?: string; items: [string, number | undefined][] }) {
  return (
    <ul aria-label={label} className={styles.facts}>
      {items.map(([name, value]) => (
        <li key={name}>
          {name}: <b>{value === undefined ? 'Unavailable' : formatNumber(value)}</b>
        </li>
      ))}
    </ul>
  );
}

export function SendingAccess({ onlyProblems = false }: { onlyProblems?: boolean }) {
  const query = useApi<SendingPolicy>('sending-policy', 15000);
  const policy = query.error ? undefined : query.data;
  if (onlyProblems && (query.isPending || policy?.state === 'approved')) return null;
  return (
    <section aria-label="Organization sending access" data-tour="sending-access">
      <Card className={styles.access}>
        <div className={styles.accessHead}>
          <h2 className={styles.accessTitle}>Sending access</h2>
          {policy && <StatusPill tone={tones[policy.state]}>{words(policy.state)}</StatusPill>}
        </div>
        {policy ? (
          <>
            <div className={styles.accessWords}>
              <p>{meanings[policy.state]}</p>
              {policy.suspension_reason && <p>Reason: {policy.suspension_reason}</p>}
            </div>
            <Progress
              label="Recipients in the last 24 hours"
              value={policy.usage.sent_24h}
              max={policy.daily_limit}
              tone="quota"
              labelled
              className={styles.accessQuota}
            />
            <div className={styles.accessFacts}>
              <Facts
                items={[
                  ['Reserved', policy.usage.reserved],
                  ['Per-minute limit', policy.per_minute_limit],
                ]}
              />
              <Facts
                label="Authenticated sending feedback"
                items={[
                  ['24-hour recipient cohort', policy.feedback?.recipients_24h],
                  ['Hard bounces', policy.feedback?.hard_bounces],
                  ['Complaints', policy.feedback?.complaints],
                  ['Unknown bounces', policy.feedback?.unknown],
                ]}
              />
            </div>
            {Boolean(policy.feedback?.unknown) && (
              <Quiet>
                Unknown bounce classifications do not count toward the hard-bounce rate. Sending
                access is reviewed separately from recipient suppression.
              </Quiet>
            )}
          </>
        ) : query.isPending ? (
          <Quiet>Loading sending access…</Quiet>
        ) : (
          <div className={styles.accessFailed}>
            <Quiet>Sending access is unavailable. Retry to check the current policy.</Quiet>
            <Button
              size="sm"
              variant="outline"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Retry sending access
            </Button>
          </div>
        )}
      </Card>
    </section>
  );
}

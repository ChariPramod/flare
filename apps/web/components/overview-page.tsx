'use client';
import { Activity, Code2, RefreshCw } from 'lucide-react';
import { useApi, type Session } from '../lib/api';
import { CodeCallout } from './ds/code-callout';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns } from './ds/page-layout';
import { StatTile } from './ds/stat-tile';
import { TextLink } from './ds/text-link';
import styles from './overview.module.css';
import {
  AccessCard,
  AllowanceCard,
  AttentionCard,
  FeedbackCard,
  FirstStepsCard,
  NextStepCard,
  ReadinessCard,
  RecentCard,
  Shortcuts,
} from './overview/cards';
import {
  firstSteps,
  isReady,
  nextStep,
  type Domain,
  type Email,
  type SendingPolicy,
} from './overview/state';
import { useSendSamples } from './send-samples';
import { useLastDay, useQuiet, type ApiKey } from './side-panel/sections/data';
import { clock, lastHours } from './side-panel/sections/numbers';

export function OverviewPage({
  session,
  environmentName,
}: {
  session: Session;
  environmentName: string;
}) {
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  const domains = useApi<Domain[]>('domains', 30000);
  const emails = useApi<Email[]>('emails', 30000);
  const lastDay = useLastDay();
  const samples = useSendSamples(domains.data?.find(isReady)?.name);
  const { role, production } = session.principal;
  const writable = role !== 'viewer';
  const keys = useQuiet<ApiKey[]>(writable ? 'api-keys' : undefined);
  const queries = [policy, domains, emails];
  const refreshing = queries.some(({ isFetching }) => isFetching);
  const unavailable = queries.some(({ error }) => error);
  const updatedAt = Math.min(...queries.map(({ dataUpdatedAt }) => dataUpdatedAt));
  const step =
    !unavailable && policy.data && domains.data && emails.data
      ? nextStep({
          policy: policy.data,
          domains: domains.data,
          emails: emails.data,
          writable,
          production,
        })
      : undefined;
  const steps =
    writable && !unavailable && keys.data && domains.data && emails.data
      ? firstSteps({
          keys: keys.data.filter(({ revoked_at }) => !revoked_at).length,
          domains: domains.data,
          sent: emails.data.length > 0,
        })
      : [];
  const starting = steps.some(({ done }) => !done);
  const now = new Date();
  const hours = lastDay.data && !lastDay.error ? lastHours(lastDay.data.data, now) : undefined;
  const ordered = {
    ...emails,
    data: emails.data?.toSorted(
      (left, right) => Date.parse(right.created_at) - Date.parse(left.created_at),
    ),
  } as typeof emails;
  const approved = policy.data?.state === 'approved';
  const startCard = starting && <FirstStepsCard steps={steps} />;
  return (
    <PageBody>
      <PageHeader
        title="Overview"
        description={
          <>
            How sending works right now in {environmentName}.{' '}
            <span role="status" aria-label="Overview refresh status" className={styles.fresh}>
              {refreshing
                ? 'Updating overview…'
                : unavailable
                  ? 'Some data is unavailable.'
                  : `Updated ${clock(new Date(updatedAt))}.`}
            </span>
          </>
        }
        actions={[
          {
            label: 'Refresh overview',
            icon: <RefreshCw size={16} />,
            disabled: refreshing,
            onSelect: () =>
              void Promise.allSettled([...queries, lastDay].map((query) => query.refetch())),
          },
          { label: 'View activity', icon: <Activity size={16} />, href: '/activity' },
        ]}
      />
      {approved && startCard}
      {!(starting && step?.setup) && (
        <NextStepCard
          step={step}
          title={
            unavailable
              ? 'Let’s get a current view of your workspace.'
              : (step?.title ?? 'Checking your workspace…')
          }
          text={
            unavailable
              ? 'Some checks could not be loaded. Retry below to see the current policy, domains and email activity.'
              : (step?.description ?? 'Loading sending policy, sender checks and recent emails.')
          }
        />
      )}
      <div className={styles.four}>
        <div data-wide={hours ? '' : undefined}>
          {hours && lastDay.data && (
            <StatTile
              label="Sent in the last 24 hours"
              value={lastDay.data.totals.sent}
              note={lastDay.data.totals.sent ? 'Recipients, by hour' : 'Nothing sent yet'}
              values={lastDay.data.totals.sent ? hours.map(({ value }) => value) : undefined}
              titles={hours.map(({ at }) => clock(at))}
            />
          )}
          <AccessCard query={policy} />
          <AllowanceCard query={policy} />
          <ReadinessCard
            query={domains}
            production={production}
            environmentName={environmentName}
          />
        </div>
      </div>
      {!approved && startCard}
      <PageColumns
        asideLabel="Feedback and shortcuts"
        aside={
          <>
            <FeedbackCard query={policy} />
            <Shortcuts builds={writable && !production} />
          </>
        }
      >
        <AttentionCard query={ordered} />
        <RecentCard query={ordered} writable={writable} environmentName={environmentName} />
      </PageColumns>
      <CodeCallout
        icon={<Code2 />}
        title="Send from your code"
        description="Set FLARE_API_KEY to one of your keys, then run it. The last value is an idempotency key: sending it twice sends one email."
        samples={samples}
        links={
          writable && (
            <>
              <TextLink href="/api-keys" arrow>
                API keys
              </TextLink>
              <TextLink href="/logs" arrow>
                Request logs
              </TextLink>
            </>
          )
        }
      />
    </PageBody>
  );
}

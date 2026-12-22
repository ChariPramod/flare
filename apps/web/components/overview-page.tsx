'use client';
import { Code2, RefreshCw, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { useApi, type Session } from '../lib/api';
import type { DeliverySettings } from './delivery-mode';
import { PageHeader } from './ds/page-header';
import { PageBody, PageColumns } from './ds/page-layout';
import { StatTile } from './ds/stat-tile';
import { emailsHref, notDelivered } from './operations/links';
import styles from './overview.module.css';
import {
  AccessCard,
  AllowanceCard,
  NextStepCard,
  ReadinessCard,
  Shortcuts,
} from './overview/cards';
import { AttentionCard, RecentCard } from './overview/lists';
import { FirstRequest, FirstStepsCard, SendCode } from './overview/start';
import {
  firstSteps,
  isReady,
  nextStep,
  weekOf,
  type Domain,
  type Email,
  type Outcomes,
  type SendingPolicy,
} from './overview/state';
import { useDays, useQuiet, type ApiKey } from './side-panel/sections/data';
import { clock, dayStart, share } from './side-panel/sections/numbers';

const sumOf = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
const dayName = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long' });

function OutcomeTiles({ week }: { week: Outcomes }) {
  const range = { start: week.days[0]!, end: week.days.at(-1)! };
  const sent = sumOf(week.sent);
  const titles = week.days.map(dayName);
  const tiles = [
    {
      label: 'Sent',
      values: week.sent,
      note: 'Recipients, last 7 days',
      filter: { reached: 'sent' },
    },
    { label: 'Delivered', values: week.delivered, filter: { reached: 'delivered' } },
    { label: 'Not delivered', values: week.lost, filter: { status: notDelivered } },
  ];
  return tiles.map(({ label, values, note, filter }) => {
    const value = sumOf(values);
    return (
      <StatTile
        key={label}
        label={label}
        value={value}
        note={note ?? `${share(value, sent)} of the recipients`}
        values={value ? values : undefined}
        titles={titles}
        href={emailsHref(filter, range)}
      />
    );
  });
}

export function OverviewPage({
  session,
  environmentName,
}: {
  session: Session;
  environmentName: string;
}) {
  const now = new Date();
  const [coding, setCoding] = useState(false);
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  const domains = useApi<Domain[]>('domains', 30000);
  const emails = useApi<Email[]>('emails', 30000);
  const waiting = emails.data?.length === 0;
  useApi<Email[]>('emails', waiting ? 4000 : undefined);
  const volume = useDays(dayStart(now, 6));
  const settings = useQuiet<DeliverySettings>('platform/settings');
  const { role, production } = session.principal;
  const writable = role !== 'viewer';
  const keys = useQuiet<ApiKey[]>(writable ? 'api-keys' : undefined);
  const queries = [policy, domains, emails];
  const refreshing = queries.some(({ isFetching }) => isFetching);
  const unavailable = queries.some(({ error }) => error);
  const updatedAt = Math.min(...queries.map(({ dataUpdatedAt }) => dataUpdatedAt));
  const step =
    !unavailable && policy.data && domains.data
      ? nextStep({ policy: policy.data, domains: domains.data, writable })
      : undefined;
  const steps =
    writable && waiting && !unavailable && keys.data && domains.data
      ? firstSteps({
          keys: keys.data.filter(({ revoked_at }) => !revoked_at).length,
          domains: domains.data,
        })
      : [];
  const ordered = {
    ...emails,
    data: emails.data?.toSorted(
      (left, right) => Date.parse(right.created_at) - Date.parse(left.created_at),
    ),
  } as typeof emails;
  const approved = policy.data?.state === 'approved';
  const domain = domains.data?.find(isReady)?.name;
  const outcomes = volume.data && !volume.error && !waiting && (
    <div data-tour="overview-outcomes">
      <OutcomeTiles week={weekOf(volume.data.data, now)} />
    </div>
  );
  return (
    <PageBody>
      <PageHeader
        title="Overview"
        description={
          <>
            What your code sent from {environmentName}, and what needs you.{' '}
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
              void Promise.allSettled([...queries, volume].map((query) => query.refetch())),
          },
          { label: 'Request logs', icon: <ScrollText size={16} />, href: '/logs' },
          ...(writable && !waiting
            ? [
                {
                  label: 'Send from your code',
                  icon: <Code2 size={16} />,
                  onSelect: () => setCoding(true),
                },
              ]
            : []),
        ]}
      />
      {unavailable ? (
        <NextStepCard
          title="Some checks could not be loaded."
          text="Retry below to see what this environment can send right now."
        />
      ) : (
        step &&
        !(steps.length && step.setup) && (
          <NextStepCard step={step} title={step.title} text={step.description} />
        )
      )}
      {approved && steps.length > 0 && <FirstStepsCard steps={steps} />}
      {approved && writable && waiting && <FirstRequest domain={domain} />}
      <div className={styles.row}>
        {approved && outcomes}
        <div className={styles.state} data-tour="overview-state">
          <AccessCard query={policy} settings={settings.data} />
          <AllowanceCard query={policy} />
          <ReadinessCard
            query={domains}
            production={production}
            environmentName={environmentName}
          />
        </div>
        {!approved && outcomes}
      </div>
      {!approved && steps.length > 0 && <FirstStepsCard steps={steps} />}
      {!approved && writable && waiting && <FirstRequest domain={domain} />}
      <PageColumns asideLabel="Shortcuts" aside={<Shortcuts builds={writable && !production} />}>
        <AttentionCard query={ordered} />
        <RecentCard query={ordered} writable={writable} environmentName={environmentName} />
      </PageColumns>
      <SendCode domain={domain} open={coding} onOpenChange={setCoding} />
    </PageBody>
  );
}

'use client';
import type { SendingPolicy } from '../../../lib/campaign-home';
import { Axis, BarHistogram, ProgressBar } from './charts';
import { useLastDay, useQuiet } from './data';
import { busiest, clock, lastHours, plural, share, whole } from './numbers';
import { QuerySection, State } from './parts';
import styles from './sections.module.css';

const health = {
  healthy: ['sage', 'Healthy'],
  watch: ['amber', 'Watch'],
  act: ['red', 'Needs action'],
} as const;

export function LastDay() {
  const query = useLastDay();
  const { data } = useQuiet<{ status: keyof typeof health }>(
    'platform/health/deliverability?days=1',
  );
  const verdict = data && health[data.status];
  return (
    <QuerySection
      query={query}
      label="Last 24 hours"
      empty="No emails sent yet"
      isEmpty={({ totals }) => !totals.sent}
      note={() => verdict && <State tone={verdict[0]}>{verdict[1]}</State>}
    >
      {({ data, totals }) => {
        const hours = lastHours(data, new Date());
        const values = hours.map((item) => item.value);
        const top = busiest(values);
        return (
          <div className={styles.chart}>
            <BarHistogram
              values={values}
              highlight={top}
              titles={hours.map(({ at, value }) => `${clock(at)} · ${plural(value, 'email')}`)}
              summary={`${plural(totals.sent, 'email')} sent in the last 24 hours${
                top < 0 ? '' : `, most of them at ${clock(hours[top]!.at)}`
              }`}
            />
            <Axis labels={[0, 6, 12, 18, 23].map((index) => clock(hours[index]!.at).slice(0, 2))} />
            <div className={styles.caption}>
              <span>{whole(totals.sent)} sent</span>
              <span>{whole(totals.bounced)} bounced</span>
            </div>
          </div>
        );
      }}
    </QuerySection>
  );
}

function DailyLimit() {
  const { data } = useQuiet<SendingPolicy>('sending-policy', 30);
  if (!data?.daily_limit || !data.usage) return null;
  const limit = data.daily_limit;
  const used = data.usage.sent_24h + data.usage.reserved;
  return (
    <div className={styles.cards}>
      <div className={styles.card}>
        <div className={styles.line}>
          <span className={styles.cardTitle}>Daily limit</span>
          <span className={styles.figure}>{share(used, limit)}</span>
        </div>
        <ProgressBar
          value={used / limit}
          tone={used / limit >= 0.9 ? 'amber' : undefined}
          label={`${used.toLocaleString()} of ${limit.toLocaleString()} daily emails used`}
        />
        <span className={styles.figure}>
          <b>{used.toLocaleString()}</b> / {limit.toLocaleString()}
        </span>
      </div>
    </div>
  );
}

export const HomeSection = () => (
  <>
    <LastDay />
    <DailyLimit />
  </>
);

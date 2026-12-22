'use client';
import { Card } from '../../ds/card';
import { BarHistogram } from './bars';
import { health, useDeliveryHealth, useLastDay } from './data';
import { busiest, clock, lastHours, plural, whole } from './numbers';
import { QuerySection, State } from './parts';
import styles from './sections.module.css';

const ticks = [0, 6, 12, 18, 23];

export function LastDay({ card = false }: { card?: boolean }) {
  const query = useLastDay();
  const { data } = useDeliveryHealth();
  const verdict = data && health[data.status];
  const section = (
    <QuerySection
      query={query}
      label="Last 24 hours"
      empty="No emails sent yet"
      isEmpty={({ totals }) => !totals.sent}
      note={() => verdict && <State tone={verdict[0]}>{verdict[1]}</State>}
    >
      {({ data, totals }) => {
        const hours = lastHours(data, new Date());
        const bounced = `${whole(totals.bounced)} bounced`;
        const top = busiest(hours.map((item) => item.value));
        return (
          <>
            {card && (
              <div className={styles.headline}>
                <strong>{whole(totals.sent)}</strong>
                <span>sent</span>
              </div>
            )}
            <BarHistogram
              highlight={top}
              bars={hours.map(({ at, value }, index) => ({
                value,
                title: `${clock(at)} · ${plural(value, 'email')}`,
                tick: ticks.includes(index) ? clock(at).slice(0, 2) : undefined,
              }))}
              start={card ? bounced : `${whole(totals.sent)} sent`}
              end={card ? '' : bounced}
              summary={`${plural(totals.sent, 'email')} sent in the last 24 hours${
                top < 0 ? '' : `, most of them at ${clock(hours[top]!.at)}`
              }`}
            />
          </>
        );
      }}
    </QuerySection>
  );
  return card && (query.isPending || query.data) ? (
    <Card className={styles.pulse}>{section}</Card>
  ) : (
    section
  );
}

export const HomeSection = () => <LastDay />;

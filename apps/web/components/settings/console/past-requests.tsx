'use client';
import { useSyncExternalStore } from 'react';
import { Button } from '../../ds/button';
import { SectionCard } from '../../ds/page-layout';
import { StatusCode } from '../../operations/log-parts';
import { When } from '../../sending-parts';
import styles from './console.module.css';
import { forgetRequests, readHistory, watchHistory, type PastRequest } from './history';
import { MethodName } from './operation-picker';

const none: PastRequest[] = [];

export function PastRequests({
  userId,
  environment,
  onOpen,
}: {
  userId: string;
  environment: string;
  onOpen: (request: PastRequest) => void;
}) {
  const items = useSyncExternalStore(
    watchHistory,
    () => readHistory(userId),
    () => none,
  ).filter((past) => past.environment === environment);
  return (
    <SectionCard
      flush={items.length > 0}
      role="region"
      aria-label="Your last requests"
      title="Your last requests"
      description="Kept in this browser only, for this environment. Secrets in a body are taken out first, and answers are never kept."
      data-tour="console-history"
      action={
        items.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => forgetRequests(userId, environment)}>
            Clear
          </Button>
        )
      }
    >
      {items.length ? (
        <ul className={styles.past}>
          {items.map((past) => (
            <li key={past.id}>
              <button type="button" onClick={() => onOpen(past)}>
                <MethodName method={past.method} />
                <span className={styles.pastAddress} title={past.address}>
                  {past.address}
                </span>
                <StatusCode status={past.status} />
                <span className={styles.pastTime}>
                  <When at={past.at} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>What you send here is listed, so you can send it again.</p>
      )}
    </SectionCard>
  );
}

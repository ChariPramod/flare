'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import { StatusDot } from '../ds/status-dot';
import { TextLink } from '../ds/text-link';
import { AlertList } from './alert-list';
import type { Alert, Rule } from './alerts';
import styles from './board.module.css';
import type { Listed } from './data';
import { ReportCard } from './parts';

export function AlertsCard({
  open,
  resolved,
  rules,
}: {
  open: UseQueryResult<Listed<Alert>>;
  resolved: UseQueryResult<Listed<Alert>>;
  rules?: Rule[];
}) {
  const closed = resolved.data?.data.slice(0, 2) ?? [];
  return (
    <ReportCard
      title="Alerts"
      query={open}
      action={
        <TextLink href="/alerts" arrow>
          All rules
        </TextLink>
      }
    >
      {({ data }) => (
        <div className={styles.alerts}>
          {data.length ? (
            <AlertList label="Open alerts" alerts={data.slice(0, 3)} rules={rules} />
          ) : (
            <p className={styles.calm}>
              <StatusDot tone="sage" />
              Nothing is wrong right now.
            </p>
          )}
          {data.length > 3 && (
            <TextLink href="/alerts">
              {data.length - 3} more open {data.length === 4 ? 'alert' : 'alerts'}
            </TextLink>
          )}
          {closed.length > 0 && (
            <section aria-label="Recently resolved" className={styles.resolved}>
              <h4>Resolved</h4>
              <AlertList label="Resolved alerts" alerts={closed} rules={rules} />
            </section>
          )}
        </div>
      )}
    </ReportCard>
  );
}

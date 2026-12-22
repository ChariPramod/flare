'use client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, date } from '../../lib/api';
import { Banner } from '../ds/banner';
import { SkeletonText } from '../ds/skeleton';
import { amount, openFor, testVerdict, type RuleTest as Test } from './alerts';
import { ReadError } from './parts';
import styles from './rule-dialog.module.css';

const pause = 500;
const most = 3;

export function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), pause);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export function RuleTest({ path, body }: { path: string; body: string }) {
  const query = useQuery({
    queryKey: ['api', path, body],
    queryFn: () => api<Test>(path, 'POST', JSON.parse(body)),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const test = query.data;
  const verdict = test && testVerdict(test);
  return (
    <section aria-label="The last 7 days with this rule" className={styles.test}>
      <h3>The last 7 days with this rule</h3>
      <ReadError query={query} />
      {query.isPending && <SkeletonText lines={2} />}
      {test && verdict && !query.error && (
        <div aria-busy={query.isPlaceholderData || undefined} className={styles.verdict}>
          <Banner tone={verdict.tone}>{verdict.text}</Banner>
          {test.alerts.length > 0 && (
            <ul>
              {test.alerts.slice(0, most).map((alert) => (
                <li key={alert.triggered_at}>
                  <time dateTime={alert.triggered_at}>{date(alert.triggered_at)}</time>
                  <span>
                    {amount(alert.highest_value, test.unit)}
                    {alert.resolved_at
                      ? `, for ${openFor({ created_at: alert.triggered_at, resolved_at: alert.resolved_at })}`
                      : ', still open'}
                  </span>
                </li>
              ))}
              {test.alert_count > most && <li>and {test.alert_count - most} more</li>}
            </ul>
          )}
          {test.note && <p>{test.note}</p>}
        </div>
      )}
    </section>
  );
}

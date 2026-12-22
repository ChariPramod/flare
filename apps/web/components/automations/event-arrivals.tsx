'use client';

import { isMissing, useApi } from '../../lib/api';
import { shortMoment } from '../campaign-model';
import { TextLink } from '../ds/text-link';
import type { CursorPage } from '../sending-list';
import { runStatus } from '../workflows/run-text';
import styles from './events.module.css';

export type Arrival = {
  id: string;
  event: string;
  contact: { id: string; email: string | null };
  payload: Record<string, unknown>;
  created_at: string;
  runs: { id: string; automation_id: string; automation_name: string; status: string }[];
};

export function EventArrivals({ event }: { event: string }) {
  const query = useApi<CursorPage<Arrival>>(
    `platform/events/received?${new URLSearchParams({ event, limit: '5' })}`,
    5000,
  );
  if (query.isPending || (isMissing(query.error) && !query.data)) return null;
  const rows = query.data?.data ?? [];
  return (
    <section className={styles.part} data-tour="automations-arrivals">
      <h3>Last arrivals</h3>
      {!query.data ? (
        <p className={styles.note}>Flare could not read the last arrivals. It tries again.</p>
      ) : rows.length ? (
        <ul className={styles.lines}>
          {rows.map(({ id, contact, created_at, runs }) => (
            <li key={id}>
              <span>
                {contact.email ? (
                  <TextLink href={`/audience/contacts/${contact.id}`} variant="inherit">
                    {contact.email}
                  </TextLink>
                ) : (
                  'A deleted contact'
                )}
                <small>
                  {runs.length
                    ? runs.map((run, index) => (
                        <span key={run.id}>
                          {index > 0 && ', '}
                          <TextLink href={`/automations/runs/${run.id}`} variant="inherit">
                            {run.automation_name}
                          </TextLink>{' '}
                          {runStatus({ status: run.status, next_step_at: null }).text.toLowerCase()}
                        </span>
                      ))
                    : 'Started nothing'}
                </small>
              </span>
              <time dateTime={created_at}>{shortMoment(created_at)}</time>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>
          None yet. When your app sends one, it shows up here within seconds.
        </p>
      )}
    </section>
  );
}

'use client';

import { TextLink } from '../ds/text-link';
import { When, WithCode } from '../sending-parts';
import { RunStatusPill } from '../workflows/run-steps';
import { errorOf, type RunSummary } from '../workflows/run-text';
import styles from './people.module.css';

export const runHref = (run: Pick<RunSummary, 'id' | 'workflow_id'>) =>
  `/activity/${run.id}?workflow=${encodeURIComponent(run.workflow_id)}`;

export function RunList({
  label,
  runs,
  name,
}: {
  label: string;
  runs: RunSummary[];
  name: (run: RunSummary) => string;
}) {
  return (
    <ul aria-label={label} className={styles.runs}>
      {runs.map((run) => {
        const error = errorOf(run.error);
        return (
          <li key={run.id}>
            <span className={styles.runWords}>
              <TextLink variant="quiet" href={runHref(run)}>
                {name(run)}
              </TextLink>
              {error && (
                <small>
                  <WithCode text={error.message} />
                </small>
              )}
            </span>
            <RunStatusPill run={run} />
            <When at={run.created_at} />
          </li>
        );
      })}
    </ul>
  );
}

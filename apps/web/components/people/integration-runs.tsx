'use client';

import { useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { StatusPill } from '../ds/badge';
import { TextLink } from '../ds/text-link';
import type { CursorPage } from '../sending-list';
import { When, WithCode } from '../sending-parts';
import { runPerson, type RunDetail, type RunSummary } from '../workflows/run-text';
import styles from './integrations.module.css';
import type { Integration } from './providers';

export function IntegrationRuns({ row }: { row: Integration }) {
  const latest = useApi<CursorPage<RunSummary>>(
    `platform/workflows/runs?${new URLSearchParams({ integration: row.identifier, limit: '5' })}`,
  ).data;
  if (!latest) return null;
  if (!latest.data.length)
    return <p className={styles.text}>No workflow message went through it yet.</p>;
  return (
    <>
      <ul className={styles.rows}>
        {latest.data.map((run) => (
          <Message key={run.id} run={run} channel={row.channel} />
        ))}
      </ul>
      <TextLink
        href={hrefOf('workflow-run', { filter: { view: 'people', integration: row.identifier } })}
        arrow
      >
        See every run
      </TextLink>
    </>
  );
}

function Message({ run, channel }: { run: RunSummary; channel: string }) {
  const detail = useApi<RunDetail>(
    `platform/workflows/${encodeURIComponent(run.workflow_id)}/runs/${run.id}`,
  ).data;
  const step = detail?.steps.findLast(({ type }) => type === channel);
  const failed = step?.status === 'failed';
  const sent = step?.status === 'completed';
  return (
    <li>
      <span className={styles.rowWords}>
        <TextLink
          variant="quiet"
          href={hrefOf('workflow-run', { id: run.id, parent_id: run.workflow_id })}
        >
          {`${run.workflow_id} for ${runPerson(run)}`}
        </TextLink>
        {step?.error && (
          <small>
            <WithCode text={step.error.message} />
          </small>
        )}
      </span>
      {step && (
        <StatusPill tone={failed ? 'red' : sent ? 'sage' : 'neutral'}>
          {failed ? 'Failed' : sent ? 'Sent' : 'Not sent'}
        </StatusPill>
      )}
      <When at={run.created_at} />
    </li>
  );
}

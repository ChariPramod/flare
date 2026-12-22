'use client';

import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import { date, isUnknownItem, pretty, useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { CodeBlock } from '../ds/code-block';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageColumns, SectionCard } from '../ds/page-layout';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, NotFound, ProblemBanner } from '../sending-parts';
import { RunActions, RunStatusPill, RunSteps } from '../workflows/run-steps';
import { isDeleted, runPerson, type RunDetail as Run } from '../workflows/run-text';
import styles from './people.module.css';
import { RunAgain } from './run-again';
import { summarize, waysOut, whyText } from './run-words';
import { personHref, personName, type Person } from './person';

export const back = { label: 'Activity feed', href: '/activity' };

function useRun(workflow: string, id: string) {
  const path = `platform/workflows/${encodeURIComponent(workflow)}/runs`;
  const query = useApi<Run>(`${path}/${encodeURIComponent(id)}`, 4000);
  return { path, query };
}

export function Missing({
  title,
  query,
}: {
  title: string;
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
}) {
  return (
    <PageBody>
      <PageHeader title="Activity" back={back} />
      <NotFound
        title={isUnknownItem(query.error) ? title : 'This page could not be loaded'}
        error={query.error}
        back={{ label: 'See all activity', href: '/activity' }}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    </PageBody>
  );
}

export function Code({ title, value }: { title: string; value: unknown }) {
  if (!value || (typeof value === 'object' && !Object.keys(value).length)) return null;
  return <CodeBlock code={pretty(value)} language={title} className={styles.data} />;
}

export function StartedBy({ trigger, log }: { trigger?: string | null; log?: string | null }) {
  return (
    <>
      {trigger && (
        <KeyValue label="Started by">
          <TextLink href={hrefOf('workflow-run', { id: trigger })}>Open the trigger</TextLink>
        </KeyValue>
      )}
      {log && (
        <KeyValue label="API request">
          <TextLink href={hrefOf('log', { id: log })}>Open the request</TextLink>
        </KeyValue>
      )}
    </>
  );
}

function RunCard({ run, path, writable }: { run: Run; path: string; writable: boolean }) {
  const ways = waysOut(run);
  return (
    <SectionCard
      role="region"
      aria-label="What happened"
      title="What happened"
      data-tour="activity-run"
      description={summarize(run)}
    >
      <div className={styles.fields}>
        {run.steps.length ? (
          <RunSteps
            steps={run.steps}
            over={run.status !== 'running'}
            say={(step) => whyText(step, run)}
          />
        ) : (
          <p className={styles.quiet}>This workflow had no steps when it ran.</p>
        )}
        <div className={styles.ways}>
          <RunActions run={run} path={path} writable={writable} />
          {ways.map(({ label, href }) => (
            <TextLink key={href} href={href} arrow>
              {label}
            </TextLink>
          ))}
        </div>
      </div>
    </SectionCard>
  );
}

export function RunDetail({
  id,
  workflow,
  writable,
}: {
  id: string;
  workflow: string;
  writable: boolean;
}) {
  const { path, query } = useRun(workflow, id);
  const run = query.data;
  const [again, setAgain] = useState(false);
  const definition = useApi<WorkflowRow>(`workflows/${encodeURIComponent(workflow)}`);
  if (query.isPending) return <DetailSkeleton label="Loading this run" />;
  if (!run) return <Missing title="There is no run with this ID" query={query} />;
  const name = definition.data?.definition.name ?? run.workflow_id;
  return (
    <PageBody>
      <PageHeader
        back={back}
        title={name}
        status={<RunStatusPill run={run} />}
        description={`For ${runPerson(run)} · ${date(run.created_at)}`}
        actions={
          writable && !isDeleted(run.subscriber_id)
            ? [{ label: 'Run again', icon: <RotateCw size={16} />, onSelect: () => setAgain(true) }]
            : []
        }
      />
      <PageTrail items={[{ label: name }]} />
      <ProblemBanner
        title="This page may be out of date"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <PageColumns
        asideLabel="About this run"
        aside={
          <>
            <PersonCard id={run.subscriber_id} />
            <SectionCard title="Details" data-tour="activity-details">
              <div className={styles.fields}>
                <KeyValueList>
                  <KeyValue label="Workflow">
                    <TextLink href={hrefOf('workflow', { id: run.workflow_id })}>{name}</TextLink>
                  </KeyValue>
                  <StartedBy trigger={run.trigger_id} log={run.log_id} />
                  {run.next_step_at && (
                    <KeyValue label="Next step">{date(run.next_step_at)}</KeyValue>
                  )}
                  {run.completed_at && <KeyValue label="Ended">{date(run.completed_at)}</KeyValue>}
                  <KeyValue label="Run ID" mono copy={run.id}>
                    {run.id}
                  </KeyValue>
                  <KeyValue label="Transaction ID" mono copy={run.transaction_id}>
                    {run.transaction_id}
                  </KeyValue>
                </KeyValueList>
                <Code title="Payload" value={run.payload} />
                <Code title="Overrides" value={run.overrides} />
                <Code title="Context" value={run.context} />
              </div>
            </SectionCard>
          </>
        }
      >
        <RunCard run={run} path={path} writable={writable} />
      </PageColumns>
      <RunAgain
        name={name}
        open={again}
        close={() => setAgain(false)}
        trigger={{
          name: run.workflow_id,
          to: run.subscriber_id,
          payload: run.payload,
          overrides: run.overrides,
          context: run.context,
        }}
      />
    </PageBody>
  );
}

function PersonCard({ id }: { id: string }) {
  return isDeleted(id) ? (
    <SectionCard title="Person">
      <p className={styles.quiet}>
        This person was deleted. The run stays for your counts, without its content.
      </p>
    </SectionCard>
  ) : (
    <Profile id={id} />
  );
}

function Profile({ id }: { id: string }) {
  const query = useApi<Person>(`platform/subscribers/${encodeURIComponent(id)}`);
  const person = query.data;
  return (
    <SectionCard title="Person" link={{ label: 'Open profile', href: personHref(id) }}>
      <KeyValueList>
        <KeyValue label="Subscriber ID" mono copy={id}>
          {id}
        </KeyValue>
        {person && (
          <>
            <KeyValue label="Name">{personName(person)}</KeyValue>
            <KeyValue label="Email address">
              {person.email || <span className={styles.none}>Not set</span>}
            </KeyValue>
            <KeyValue label="Phone number">
              {person.phone || <span className={styles.none}>Not set</span>}
            </KeyValue>
          </>
        )}
      </KeyValueList>
    </SectionCard>
  );
}

export function OneRun({
  id,
  workflow,
  writable,
}: {
  id: string;
  workflow: string;
  writable: boolean;
}) {
  const { path, query } = useRun(workflow, id);
  return (
    <SkeletonSwap
      loading={query.isPending}
      label="Loading the steps"
      skeleton={
        <SectionCard title="What happened">
          <SkeletonRow columns={2} />
          <SkeletonRow columns={2} />
          <SkeletonRow columns={2} />
        </SectionCard>
      }
    >
      {query.data ? (
        <div className={styles.columnsStack}>
          <RunCard run={query.data} path={path} writable={writable} />
          <PersonCard id={query.data.subscriber_id} />
        </div>
      ) : (
        <ProblemBanner
          title="The steps could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
    </SkeletonSwap>
  );
}

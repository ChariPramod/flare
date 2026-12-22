'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CircleX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, date, pretty, useApi, isUnknownItem, type WorkflowRow } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { CodeBlock } from '../ds/code-block';
import { ConfirmDialog } from '../ds/dialog';
import { EmptyState } from '../ds/empty-state';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader, type PageAction } from '../ds/page-header';
import { PageBody, PageColumns, SectionCard } from '../ds/page-layout';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { PageTrail } from '../page-trail';
import type { CursorPage } from '../sending-list';
import { DetailSkeleton, NotFound, ProblemBanner } from '../sending-parts';
import { RunActions, RunStatusPill, RunSteps } from '../workflows/run-steps';
import type { RunDetail as Run, RunSummary } from '../workflows/run-text';
import styles from './people.module.css';
import { RunList } from './run-list';
import { summarize, waysOut, whyText } from './run-words';
import { subscriberHref, subscriberName, type Subscriber } from './subscriber-form';
import { triggerState, type Trigger } from './triggers';

const back = { label: 'Activity feed', href: '/activity' };
const peopleShown = 50;

function useRun(workflow: string, id: string) {
  const path = `platform/workflows/${encodeURIComponent(workflow)}/runs`;
  const query = useApi<Run>(`${path}/${encodeURIComponent(id)}`, 4000);
  return { path, query };
}

function Missing({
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

function Code({ title, value }: { title: string; value: unknown }) {
  if (!value || (typeof value === 'object' && !Object.keys(value).length)) return null;
  return <CodeBlock code={pretty(value)} language={title} className={styles.data} />;
}

function RunCard({ run, path, writable }: { run: Run; path: string; writable: boolean }) {
  const ways = waysOut(run);
  return (
    <SectionCard
      role="region"
      aria-label="What happened"
      title="What happened"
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
        description={`For ${run.subscriber_id} · ${date(run.created_at)}`}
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
            <SectionCard title="Details">
              <div className={styles.fields}>
                <KeyValueList>
                  <KeyValue label="Workflow">
                    <TextLink href={`/workflows/${encodeURIComponent(run.workflow_id)}`}>
                      {name}
                    </TextLink>
                  </KeyValue>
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
    </PageBody>
  );
}

function PersonCard({ id }: { id: string }) {
  const query = useApi<Subscriber>(`subscribers/${encodeURIComponent(id)}`);
  const person = query.data;
  return (
    <SectionCard title="Person" link={{ label: 'Open profile', href: subscriberHref(id) }}>
      <KeyValueList>
        <KeyValue label="Subscriber ID" mono copy={id}>
          {id}
        </KeyValue>
        {person && (
          <>
            <KeyValue label="Name">{subscriberName(person)}</KeyValue>
            <KeyValue label="Email address">
              {person.profile.email || <span className={styles.none}>Not set</span>}
            </KeyValue>
            <KeyValue label="Phone number">
              {person.profile.phone || <span className={styles.none}>Not set</span>}
            </KeyValue>
          </>
        )}
      </KeyValueList>
    </SectionCard>
  );
}

type TriggerDetails = Trigger & {
  payload?: unknown;
  cancellation?: { eligible: boolean; transaction_id: string; reason: string };
};

export function TriggerDetail({ id, writable }: { id: string; writable: boolean }) {
  const client = useQueryClient();
  const query = useApi<TriggerDetails>(`activity/${id}`, 4000);
  const trigger = query.data;
  const workflow = trigger?.workflow_id ?? '';
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const name =
    workflows.data?.data.find(({ identifier }) => identifier === workflow)?.definition.name ??
    workflow;
  const [asking, setAsking] = useState(false);
  if (query.isPending || workflows.isPending)
    return <DetailSkeleton label="Loading this trigger" />;
  if (!trigger) return <Missing title="There is no trigger with this ID" query={query} />;
  const { label, tone } = triggerState(trigger.status);
  const parent =
    trigger.cancellation?.transaction_id ?? trigger.parent_transaction_id ?? trigger.transaction_id;
  const wider = parent !== trigger.transaction_id;
  const stoppable =
    writable &&
    (trigger.status === 'queued' ||
      (trigger.status === 'accepted' && trigger.cancellation?.eligible));
  const cancel: PageAction = {
    label: 'Cancel trigger',
    icon: <CircleX size={16} />,
    danger: true,
    onSelect: () => setAsking(true),
  };
  return (
    <PageBody>
      <PageHeader
        back={back}
        title={name}
        status={<StatusPill tone={tone}>{label}</StatusPill>}
        description={`Triggered ${date(trigger.created_at)}`}
        actions={stoppable ? [cancel] : []}
      />
      <PageTrail items={[{ label: name }]} />
      <ProblemBanner
        title="This page may be out of date"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      {trigger.error && (
        <Banner
          tone={trigger.status === 'ambiguous' ? 'amber' : 'red'}
          title={
            trigger.status === 'ambiguous'
              ? 'Flare can’t tell if this trigger went through'
              : 'This trigger did not start'
          }
        >
          {trigger.error}
        </Banner>
      )}
      {trigger.status === 'canceled' && trigger.cancellation_status === 'pending' && (
        <Banner tone="amber" title="The cancellation is on its way">
          Runs that are in the middle of a step finish that step first.
        </Banner>
      )}
      <PageColumns
        asideLabel="About this trigger"
        aside={
          <SectionCard title="Details">
            <div className={styles.fields}>
              <KeyValueList>
                <KeyValue label="Workflow">
                  <TextLink href={`/workflows/${encodeURIComponent(workflow)}`}>{name}</TextLink>
                </KeyValue>
                <KeyValue label="Transaction ID" mono copy={trigger.transaction_id}>
                  {trigger.transaction_id}
                </KeyValue>
                {wider && (
                  <KeyValue label="Whole trigger" mono copy={parent}>
                    {parent}
                  </KeyValue>
                )}
                <KeyValue label="Attempts">{trigger.attempts}</KeyValue>
              </KeyValueList>
              <Code title="Payload" value={trigger.payload} />
            </div>
          </SectionCard>
        }
      >
        <TriggerRuns trigger={trigger} writable={writable} />
      </PageColumns>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Cancel this trigger?"
        description={`${
          wider ? 'This cancels all runs from this trigger, not only the ones on this page. ' : ''
        }Steps that have not run yet will not run. Messages already sent cannot be taken back.`}
        confirmLabel="Cancel trigger"
        cancelLabel="Keep it"
        icon={<CircleX size={18} aria-hidden="true" />}
        onConfirm={async () => {
          await api(`events/trigger/${encodeURIComponent(parent)}`, 'DELETE');
          await client.invalidateQueries({ queryKey: ['api'] });
          toast.success('Trigger cancelled');
        }}
      />
    </PageBody>
  );
}

function Runless({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SectionCard title="People">
      <EmptyState size="compact" title={title}>
        {children}
      </EmptyState>
    </SectionCard>
  );
}

function TriggerRuns({ trigger, writable }: { trigger: Trigger; writable: boolean }) {
  const query = useApi<CursorPage<RunSummary>>(
    `platform/workflows/${encodeURIComponent(trigger.workflow_id)}/runs?${new URLSearchParams({
      transaction_id: trigger.transaction_id,
      limit: String(peopleShown),
    })}`,
    4000,
  );
  const runs = query.data?.data ?? [];
  if (query.data && runs.length === 1)
    return <OneRun id={runs[0]!.id} workflow={trigger.workflow_id} writable={writable} />;
  if (query.data && !runs.length)
    return trigger.status === 'canceled' ? (
      <Runless title="Nobody was reached">It was cancelled before it started for anyone.</Runless>
    ) : ['queued', 'dispatching'].includes(trigger.status) ? (
      <Runless title="It has not started yet">
        Each person shows up here as soon as their run starts.
      </Runless>
    ) : (
      <Runless title="There is no run to show">
        The trigger reached nobody, or its runs are too old and were removed.
      </Runless>
    );
  const count = (status: RunSummary['status']) =>
    runs.filter((run) => run.status === status).length;
  const parts = [
    [count('completed'), 'completed'],
    [count('running'), 'still going'],
    [count('failed'), 'failed'],
    [count('cancelled'), 'cancelled'],
  ].filter(([amount]) => amount);
  return (
    <SectionCard
      role="region"
      aria-label="People"
      title="People"
      description={
        query.data
          ? `One run for each person: ${parts.map((part) => part.join(' ')).join(', ')}.`
          : 'One run for each person this trigger reached.'
      }
      note={
        query.data?.has_more ? `The first ${peopleShown} people are counted and shown.` : undefined
      }
      link={
        query.data?.has_more
          ? {
              label: 'See every run',
              href: `/activity?view=people&workflow=${encodeURIComponent(trigger.workflow_id)}`,
            }
          : undefined
      }
    >
      <div className={styles.fields}>
        <ProblemBanner
          title="The runs could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading the runs"
          skeleton={
            <>
              <SkeletonRow columns={3} />
              <SkeletonRow columns={3} />
            </>
          }
        >
          {runs.length > 0 && (
            <RunList label="Runs" runs={runs} name={(run) => run.subscriber_id} />
          )}
        </SkeletonSwap>
      </div>
    </SectionCard>
  );
}

function OneRun({ id, workflow, writable }: { id: string; workflow: string; writable: boolean }) {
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

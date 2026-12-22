'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CircleX, RotateCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, date, useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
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
import { DetailSkeleton, ProblemBanner } from '../sending-parts';
import { personTitle, type RunSummary } from '../workflows/run-text';
import styles from './people.module.css';
import { RunAgain } from './run-again';
import { back, Code, Missing, OneRun, StartedBy } from './run-detail';
import { RunList } from './run-list';
import { triggerState, type Trigger } from './triggers';

const peopleShown = 50;

const mostAtOnce = 100;

type TriggerDetails = Trigger & {
  payload?: {
    to?: { subscriberId: string }[];
    payload?: Record<string, unknown>;
    overrides?: Record<string, unknown>;
    context?: Record<string, unknown>;
  };
  topics?: string[] | null;
  request_id?: string | null;
  log_id?: string | null;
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
  const [again, setAgain] = useState(false);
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
  const sent = trigger.payload;
  const reached = (Array.isArray(sent?.to) ? sent.to : []).map(({ subscriberId }) => subscriberId);
  const repeat: PageAction = {
    label: 'Run again',
    icon: <RotateCw size={16} />,
    onSelect: () => setAgain(true),
  };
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
        actions={[
          ...(writable && reached.length > 0 && reached.length <= mostAtOnce ? [repeat] : []),
          ...(stoppable ? [cancel] : []),
        ]}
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
          <SectionCard title="Details" data-tour="activity-details">
            <div className={styles.fields}>
              <KeyValueList>
                <KeyValue label="Workflow">
                  <TextLink href={hrefOf('workflow', { id: workflow })}>{name}</TextLink>
                </KeyValue>
                {trigger.topics?.map((topic) => (
                  <KeyValue key={topic} label="Sent to the topic">
                    <TextLink href={hrefOf('topic', { id: topic })}>{topic}</TextLink>
                  </KeyValue>
                ))}
                <StartedBy
                  log={trigger.log_id === undefined ? trigger.request_id : trigger.log_id}
                />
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
              <Code title="Payload" value={sent?.payload} />
              <Code title="Overrides" value={sent?.overrides} />
              <Code title="Context" value={sent?.context} />
            </div>
          </SectionCard>
        }
      >
        <TriggerRuns trigger={trigger} writable={writable} />
      </PageColumns>
      <RunAgain
        name={name}
        open={again}
        close={() => setAgain(false)}
        trigger={{
          name: workflow,
          to: reached,
          payload: sent?.payload ?? {},
          overrides: sent?.overrides,
          context: sent?.context,
        }}
      />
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
              href: hrefOf('workflow-run', {
                filter: { view: 'people', q: trigger.transaction_id },
              }),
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
          {runs.length > 0 && <RunList label="Runs" runs={runs} name={personTitle} />}
        </SkeletonSwap>
      </div>
    </SectionCard>
  );
}

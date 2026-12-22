'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { CircleStop, RotateCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { date, isMissing, pretty, useAction, useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { momentText } from '../campaign-model';
import { StatusPill } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { EmptyState } from '../ds/empty-state';
import { EventTimeline, TimelineEvent } from '../ds/event-timeline';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { ProblemBanner, WithCode } from '../sending-parts';
import {
  canRetry,
  errorOf,
  fixFor,
  isDeleted,
  isOver,
  lasted,
  personTitle,
  runPerson,
  runStatus,
  stepText,
  stepTone,
  type RunDetail,
  type RunStep,
  type RunSummary,
} from './run-text';
import styles from './run-steps.module.css';
import { kindName } from './steps';

const clock = (value: string) =>
  new Date(value).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

export function RunStatusPill({ run }: { run: Pick<RunSummary, 'status' | 'next_step_at'> }) {
  const { tone, text } = runStatus(run);
  return (
    <StatusPill tone={tone} live={run.status === 'running'}>
      {text}
    </StatusPill>
  );
}

export function RunSteps({
  steps,
  over,
  say = stepText,
  label = 'Steps of this run',
}: {
  steps: RunStep[];
  over: boolean;
  say?: (step: RunStep, over: boolean) => string;
  label?: string;
}) {
  return (
    <EventTimeline aria-label={label}>
      {steps.map((step) => {
        const at = step.completed_at ?? step.started_at;
        const fix = step.status === 'failed' && step.error && fixFor(step.error, step.name);
        return (
          <TimelineEvent
            key={step.id}
            tone={stepTone(step.status)}
            pending={step.status === 'pending' || (step.status === 'skipped' && !step.started_at)}
            current={step.status === 'waiting' || step.status === 'running'}
            name={step.name}
            detail={
              <span className={styles.detail}>
                <span>
                  <span className={styles.kind}>{kindName(step.type)}</span>
                  {say(step, over)}
                </span>
                {step.error && (
                  <span className={styles.problem}>
                    <span>
                      <WithCode text={step.error.message} />
                    </span>
                    {fix && <span className={styles.fix}>{fix}</span>}
                  </span>
                )}
                {step.email_id && (
                  <TextLink href={hrefOf('email', { id: step.email_id })} arrow>
                    Open the email
                  </TextLink>
                )}
                {typeof step.output?.integration === 'string' && (
                  <TextLink href={hrefOf('integration', { id: step.output.integration })} arrow>
                    {`Sent with ${step.output.integration}`}
                  </TextLink>
                )}
              </span>
            }
            time={at ? clock(at) : undefined}
            dateTime={at ?? undefined}
            exactTime={at ? date(at) : undefined}
          />
        );
      })}
    </EventTimeline>
  );
}

export function RunActions({
  run,
  path,
  writable,
  again = canRetry(run),
  retryLabel = 'Retry from the failed step',
  retriedMessage = 'The run goes on from its failed step',
  onRetried,
}: {
  run: Pick<RunSummary, 'id' | 'status' | 'completed_at'> & { subscriber_id?: string };
  path: string;
  writable: boolean;
  again?: boolean;
  retryLabel?: string;
  retriedMessage?: string;
  onRetried?: (id: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const cancel = useAction(`${path}/${run.id}/cancel`, 'POST', false, {
    successMessage: 'Run cancelled',
  });
  const retry = useAction<{ id?: string }>(`${path}/${run.id}/retry`, 'POST', false, {
    successMessage: retriedMessage,
  });
  const over = isOver(run.status);
  if (!writable || (over && !again)) return null;
  return (
    <>
      {!over && (
        <Button
          variant="danger-outline"
          leading={<CircleStop size={16} aria-hidden="true" />}
          onClick={() => setAsking(true)}
        >
          Cancel run
        </Button>
      )}
      {again && (
        <Button
          variant="primary"
          leading={<RotateCw size={16} aria-hidden="true" />}
          loading={retry.isPending}
          onClick={() => retry.mutate({}, { onSuccess: ({ id }) => id && onRetried?.(id) })}
        >
          {retryLabel}
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<CircleStop size={18} aria-hidden="true" />}
        title="Cancel this run?"
        description="The steps that did not start yet will not run. What was already sent stays sent."
        confirmLabel="Cancel the run"
        cancelLabel="Keep it running"
        onConfirm={async () => {
          await cancel.mutateAsync({});
        }}
      />
    </>
  );
}

type Reported = Pick<
  RunSummary,
  'status' | 'status_reason' | 'error' | 'next_step_at' | 'created_at' | 'completed_at'
>;

export function RunReport({
  run,
  steps,
  say,
  noSteps,
  payloadTitle = 'Payload',
  payload,
  children,
}: {
  run: Reported;
  steps: RunStep[];
  say?: (step: RunStep, over: boolean) => string;
  noSteps: string;
  payloadTitle?: string;
  payload: unknown;
  children: ReactNode;
}) {
  const over = isOver(run.status);
  const failed = steps.find((step) => step.status === 'failed');
  const error = over ? errorOf(run.error) : null;
  const took = lasted(run.created_at, run.completed_at);
  const reason = /^cancell?ed$/.test(run.status_reason ?? '')
    ? undefined
    : run.status_reason?.replaceAll('_', ' ');
  return (
    <div className={styles.body}>
      <div className={styles.state}>
        <RunStatusPill run={run} />
        <span>
          {!over && run.next_step_at && Date.parse(run.next_step_at) > Date.now()
            ? `Goes on ${momentText(run.next_step_at)}`
            : over && run.completed_at
              ? `Ended ${momentText(run.completed_at)}`
              : `Started ${momentText(run.created_at)}`}
          {over && reason && `, ${reason}`}
        </span>
      </div>
      {error && error.message !== failed?.error?.message && (
        <Banner tone="red" title="Why it stopped">
          <WithCode text={error.message} />
        </Banner>
      )}
      <section className={styles.part}>
        <h3>Steps</h3>
        {steps.length ? (
          <RunSteps steps={steps} over={over} say={say} />
        ) : (
          <p className={styles.quiet}>{noSteps}</p>
        )}
      </section>
      <section className={styles.part}>
        <h3>Details</h3>
        <KeyValueList>
          <KeyValue label="Started">{date(run.created_at)}</KeyValue>
          {took && <KeyValue label="Took">{took}</KeyValue>}
          {children}
        </KeyValueList>
      </section>
      <section className={styles.part}>
        <h3>{payloadTitle}</h3>
        <CodeBlock language="JSON" code={pretty(payload)} />
      </section>
    </div>
  );
}

export function RunLoad({
  query,
  children,
}: {
  query: Pick<UseQueryResult, 'data' | 'error' | 'isFetching' | 'isPending' | 'refetch'>;
  children: ReactNode;
}) {
  const retry = () => void query.refetch();
  if (query.error && !query.data)
    return (
      <EmptyState
        kind="failure"
        size="compact"
        title={isMissing(query.error) ? 'This run does not exist' : 'This run did not load'}
        action={
          <Button variant="outline" size="sm" loading={query.isFetching} onClick={retry}>
            Try again
          </Button>
        }
      >
        {query.error.message}
      </EmptyState>
    );
  return (
    <>
      {query.error && (
        <ProblemBanner title="This may be out of date" error={query.error} onRetry={retry} />
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the run"
        skeleton={
          <>
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
          </>
        }
      >
        {query.data ? children : null}
      </SkeletonSwap>
    </>
  );
}

export function RunView({ workflow, id }: { workflow: string; id: string }) {
  const query = useApi<RunDetail>(
    `platform/workflows/${encodeURIComponent(workflow)}/runs/${id}`,
    3000,
  );
  const run = query.data;
  return (
    <RunLoad query={query}>
      {run && (
        <RunReport
          run={run}
          steps={run.steps}
          noSteps="This workflow had no steps when it ran."
          payload={run.payload}
        >
          <KeyValue label="Person">
            {isDeleted(run.subscriber_id) ? (
              personTitle(run)
            ) : (
              <TextLink href={hrefOf('subscriber', { id: run.subscriber_id })}>
                {run.subscriber_id}
              </TextLink>
            )}
          </KeyValue>
          <KeyValue label="Run" mono copy={run.id}>
            {run.id}
          </KeyValue>
          <KeyValue label="Trigger" mono copy={run.transaction_id}>
            {run.transaction_id}
          </KeyValue>
          <KeyValue label="Everything about it">
            <TextLink href={hrefOf('workflow-run', { id: run.id, parent_id: run.workflow_id })}>
              Open the run in Activity
            </TextLink>
          </KeyValue>
        </RunReport>
      )}
    </RunLoad>
  );
}

function RunPanel({ workflow, id, writable }: { workflow: string; id: string; writable: boolean }) {
  const path = `platform/workflows/${encodeURIComponent(workflow)}/runs`;
  const run = useApi<RunDetail>(`${path}/${id}`).data;
  return (
    <>
      <DrawerHeader title={run ? `Run for ${runPerson(run)}` : 'Run'} />
      <DrawerBody>
        <RunView workflow={workflow} id={id} />
      </DrawerBody>
      {run && writable && (!isOver(run.status) || canRetry(run)) && (
        <DrawerFooter>
          <RunActions run={run} path={path} writable={writable} />
        </DrawerFooter>
      )}
    </>
  );
}

export function RunDrawer({
  workflow,
  id,
  writable,
  onClose,
}: {
  workflow: string;
  id: string | null;
  writable: boolean;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  return (
    <Drawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        {shown && <RunPanel key={shown} workflow={workflow} id={shown} writable={writable} />}
      </DrawerContent>
    </Drawer>
  );
}

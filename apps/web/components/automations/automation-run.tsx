'use client';

import { useState } from 'react';
import { isMissing, useApi } from '../../lib/api';
import { MissingPage } from '../content-parts';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { KeyValue } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { PageTrail } from '../page-trail';
import { DetailSkeleton, EngineMissing } from '../sending-parts';
import { RunActions, RunLoad, RunReport } from '../workflows/run-steps';
import { isOver, type RunStep } from '../workflows/run-text';
import { kindName } from '../workflows/steps';
import {
  canStartAgain,
  ownType,
  runsPath,
  stepText,
  type AutomationRun,
  type RunRecord,
} from './run-text';

const pathOf = (record: RunRecord) => runsPath(record.automation_id);

function Report({ record }: { record: RunRecord }) {
  const query = useApi<AutomationRun>(`${pathOf(record)}/${record.id}`, 3000);
  const run = query.data;
  if (isMissing(query.error) && !run) return <EngineMissing />;
  const names = new Map(record.definition.steps.map(({ id, name }) => [id, name]));
  const steps = (run?.steps ?? [])
    .filter(({ type }) => type !== 'trigger')
    .map(({ key, name, type, output, ...step }): RunStep => ({
      ...step,
      id: key,
      type: ownType(type),
      name: name ?? names.get(key) ?? kindName(ownType(type)),
      output,
      email_id: typeof output?.email_id === 'string' ? output.email_id : null,
    }));
  return (
    <RunLoad query={query}>
      {run && (
        <RunReport
          run={{ ...run, status_reason: run.status_reason ?? null }}
          steps={steps}
          say={stepText}
          noSteps="This automation had no steps when it ran."
          payloadTitle="Event data"
          payload={run.event.payload}
        >
          <KeyValue label="Contact">
            {run.contact.id ? (
              <TextLink href={`/audience/contacts/${run.contact.id}`}>
                {run.contact.email ?? run.contact.id}
              </TextLink>
            ) : (
              'Deleted'
            )}
          </KeyValue>
          <KeyValue label="Started by" mono>
            {run.event.name}
          </KeyValue>
          <KeyValue label="Revision">{run.revision}</KeyValue>
          {run.retry_of && (
            <KeyValue label="Retry of">
              <TextLink href={`/automations/runs/${run.retry_of}`}>The failed run</TextLink>
            </KeyValue>
          )}
          <KeyValue label="Run" mono copy={run.id}>
            {run.id}
          </KeyValue>
        </RunReport>
      )}
    </RunLoad>
  );
}

function Actions({
  record,
  writable,
  inFooter = false,
  onOpen,
}: {
  record: RunRecord;
  writable: boolean;
  inFooter?: boolean;
  onOpen: (id: string) => void;
}) {
  const path = pathOf(record);
  const run = useApi<AutomationRun>(`${path}/${record.id}`).data;
  if (!run || !writable || (isOver(run.status) && !canStartAgain(run))) return null;
  const actions = (
    <RunActions
      run={run}
      path={path}
      writable={writable}
      again={canStartAgain(run)}
      retryLabel="Start again"
      retriedMessage="A new run started from the first step"
      onRetried={onOpen}
    />
  );
  return inFooter ? <DrawerFooter>{actions}</DrawerFooter> : actions;
}

function Panel({
  id,
  writable,
  onOpen,
}: {
  id: string;
  writable: boolean;
  onOpen: (id: string) => void;
}) {
  const query = useApi<RunRecord>(`automation-runs/${id}`);
  return (
    <>
      <DrawerHeader title="Automation run" />
      <DrawerBody>
        <RunLoad query={query}>{query.data && <Report record={query.data} />}</RunLoad>
      </DrawerBody>
      {query.data && <Actions record={query.data} writable={writable} inFooter onOpen={onOpen} />}
    </>
  );
}

export function AutomationRunDrawer({
  id,
  writable,
  onOpen,
  onClose,
}: {
  id: string | null;
  writable: boolean;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  return (
    <Drawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        {shown && <Panel key={shown} id={shown} writable={writable} onOpen={onOpen} />}
      </DrawerContent>
    </Drawer>
  );
}

export function AutomationRunPage({
  id,
  writable,
  onOpen,
}: {
  id: string;
  writable: boolean;
  onOpen: (id: string) => void;
}) {
  const query = useApi<RunRecord>(`automation-runs/${id}`);
  if (query.isPending) return <DetailSkeleton aside={false} label="Loading the run" />;
  if (!query.data)
    return (
      <MissingPage
        error={query.error}
        what="run"
        list={{ label: 'All automations', href: '/automations' }}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <PageBody width="form">
      <PageTrail
        items={[
          { label: 'Automation', href: `/automations/${query.data.automation_id}` },
          { label: 'Run' },
        ]}
      />
      <PageHeader
        title="Automation run"
        description="What happened to one contact, step by step."
        controls={<Actions record={query.data} writable={writable} onOpen={onOpen} />}
      />
      <SectionCard title="What happened">
        <Report record={query.data} />
      </SectionCard>
    </PageBody>
  );
}

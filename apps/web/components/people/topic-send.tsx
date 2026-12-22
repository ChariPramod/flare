'use client';

import { Send } from 'lucide-react';
import { useState } from 'react';
import { useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { requestCode } from '../../lib/request-code';
import { useApiAddress } from '../api-request';
import { people } from '../audience-parts';
import { CodeSamples } from '../code-samples';
import { Button } from '../ds/button';
import { EmptyState } from '../ds/empty-state';
import { SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { samplePayload } from '../workflows/steps';
import { triggerCall } from '../workflows/trigger-code';
import { TriggerDialog } from '../workflows/trigger-dialog';
import styles from './people.module.css';
import type { Topic } from './topics';

export function TopicSend({ topic, writable }: { topic: Topic; writable: boolean }) {
  const address = useApiAddress();
  const query = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const [chosen, setChosen] = useState<string>();
  const [sending, setSending] = useState(false);
  const rows = (query.data?.data ?? []).filter(({ definition }) => definition.active);
  const workflow = rows.find(({ identifier }) => identifier === (chosen ?? topic.key)) ?? rows[0];
  const trigger = {
    name: workflow?.identifier ?? 'your-workflow',
    to: { type: 'Topic' as const, topicKey: topic.key },
    payload: samplePayload(workflow?.definition.payloadSchema),
  };
  if (query.isSuccess && !workflow)
    return (
      <SectionCard title="Send to this topic">
        <EmptyState
          size="compact"
          title="No active workflow yet"
          action={
            <Button size="sm" variant="outline" href="/workflows">
              Open workflows
            </Button>
          }
        >
          A workflow holds the message. Make one, and send it to everyone in this topic.
        </EmptyState>
      </SectionCard>
    );
  return (
    <SectionCard
      title="Send to this topic"
      description="Choose the message. Everyone in the topic at that moment gets their own run."
      note="Send a context too, and only the people who joined with exactly that context are reached."
      link={
        workflow && {
          label: `Open ${workflow.definition.name}`,
          href: hrefOf('workflow', { id: workflow.identifier }),
        }
      }
      data-tour="topics-send"
    >
      <div className={styles.fields}>
        <div className={styles.sendLine}>
          <Select
            aria-label="Workflow to send"
            className={styles.sendPick}
            value={workflow?.identifier ?? ''}
            onValueChange={setChosen}
          >
            {rows.map(({ identifier, definition }) => (
              <SelectItem key={identifier} value={identifier} hint={identifier}>
                {definition.name}
              </SelectItem>
            ))}
          </Select>
          {writable && (
            <Button
              variant="outline"
              leading={<Send size={16} aria-hidden="true" />}
              disabled={!workflow || !topic.subscribers}
              onClick={() => setSending(true)}
            >
              Send it now
            </Button>
          )}
        </div>
        <CodeSamples samples={requestCode(triggerCall(trigger), address)} />
      </div>
      {workflow && (
        <TriggerDialog
          key={workflow.identifier}
          open={sending}
          close={() => setSending(false)}
          title={`Send ${workflow.definition.name} to ${people(topic.subscribers)}?`}
          description={`Everyone in ${topic.name} gets it for real. Change the sample values first.`}
          submitLabel={`Send to ${people(topic.subscribers)}`}
          trigger={trigger}
        />
      )}
    </SectionCard>
  );
}

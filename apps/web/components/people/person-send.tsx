'use client';

import { useState } from 'react';
import { useApi, type WorkflowRow } from '../../lib/api';
import { Select, SelectItem } from '../ds/select';
import { Field } from '../ds/text-field';
import { samplePayload } from '../workflows/steps';
import { triggerCall } from '../workflows/trigger-code';
import { TriggerDialog } from '../workflows/trigger-dialog';
import { FormCode } from './form-code';
import { personName, type Person } from './person';

export function PersonSend({
  person,
  open,
  close,
}: {
  person: Person;
  open: boolean;
  close: () => void;
}) {
  const query = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const [chosen, setChosen] = useState<string>();
  const rows = (query.data?.data ?? []).filter(({ definition }) => definition.active);
  const workflow = rows.find(({ identifier }) => identifier === chosen) ?? rows[0];
  const trigger = {
    name: workflow?.identifier ?? '',
    to: person.subscriber_id,
    payload: samplePayload(workflow?.definition.payloadSchema),
  };
  return (
    <TriggerDialog
      open={open}
      close={close}
      title={`Send a workflow to ${personName(person)}`}
      description="This is a real run: they get the messages, and it shows up in Activity. Change the sample values first."
      submitLabel="Send it"
      ready={Boolean(workflow)}
      trigger={trigger}
      foot={(filled) => <FormCode call={() => triggerCall(filled)} />}
    >
      <Field
        label="Workflow"
        error={query.isSuccess && !workflow && 'There is no active workflow yet.'}
      >
        <Select
          aria-label="Workflow"
          value={workflow?.identifier ?? ''}
          onValueChange={setChosen}
          disabled={!workflow}
        >
          {rows.map(({ identifier, definition }) => (
            <SelectItem key={identifier} value={identifier} hint={identifier}>
              {definition.name}
            </SelectItem>
          ))}
        </Select>
      </Field>
    </TriggerDialog>
  );
}

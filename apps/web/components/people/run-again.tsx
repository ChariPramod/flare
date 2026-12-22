'use client';

import { people } from '../audience-parts';
import type { Trigger } from '../workflows/trigger-code';
import { triggerCall } from '../workflows/trigger-code';
import { TriggerDialog } from '../workflows/trigger-dialog';
import { FormCode } from './form-code';

export function RunAgain({
  name,
  trigger,
  open,
  close,
}: {
  name: string;
  trigger: Trigger;
  open: boolean;
  close: () => void;
}) {
  const { to } = trigger;
  const who = Array.isArray(to) ? (to.length === 1 ? to[0]! : people(to.length)) : String(to);
  return (
    <TriggerDialog
      open={open}
      close={close}
      title={`Run ${name} again for ${who}?`}
      description="This starts a new run with the workflow as it is now. What was sent before is sent again."
      submitLabel="Run it again"
      trigger={trigger}
      foot={(filled) => <FormCode call={() => triggerCall(filled)} />}
    />
  );
}

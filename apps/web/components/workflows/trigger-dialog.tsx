'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api, pretty } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { FormDialog } from '../audience-parts';
import { Field } from '../ds/text-field';
import { toast } from '../ds/toast';
import { JsonEditor } from '../json-editor';
import { objectProblem } from './json-problem';
import { triggerCall, type Trigger } from './trigger-code';

export function TriggerDialog({
  open,
  close,
  title,
  description,
  submitLabel,
  trigger,
  ready = true,
  foot,
  children,
}: {
  open: boolean;
  close: () => void;
  title: string;
  description: ReactNode;
  submitLabel: string;
  trigger: Trigger;
  ready?: boolean;
  foot?: (trigger: Trigger) => ReactNode;
  children?: ReactNode;
}) {
  const { name, payload } = trigger;
  const router = useRouter();
  const client = useQueryClient();
  const [draft, setDraft] = useState<{ name: string; text: string }>();
  const shown = draft?.name === name ? draft.text : pretty(payload);
  const problem = objectProblem(shown);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setDraft(undefined);
        close();
      }}
      title={title}
      description={description}
      submitLabel={submitLabel}
      submit={() => {
        if (problem || !ready) return;
        return (async () => {
          const { ids } = await api<{ ids: string[] }>(
            'events/trigger',
            'POST',
            triggerCall({ ...trigger, payload: JSON.parse(shown) }).body,
            crypto.randomUUID(),
          );
          await client.invalidateQueries({ queryKey: ['api'] });
          toast.success('Trigger accepted');
          if (ids[0]) router.push(hrefOf('workflow-run', { id: ids[0] }));
        })();
      }}
    >
      {children}
      <Field label="Payload" error={problem || undefined}>
        <JsonEditor value={shown} onChange={(text) => setDraft({ name, text })} height={200} />
      </Field>
      {foot?.({ ...trigger, payload: problem ? payload : JSON.parse(shown) })}
    </FormDialog>
  );
}

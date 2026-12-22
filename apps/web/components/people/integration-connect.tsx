'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import { writeRules, type Rules } from '../workflows/condition';
import { kindName } from '../workflows/steps';
import { CredentialField } from './credential-field';
import { isComplete, OptionalCondition } from './optional-condition';
import { canLead, credentialsOf, needsOf, type Integration, type Provider } from './providers';
import { slugOf, slugProblem } from './slug';
import { canTest } from './trial';

export type Offer = { channel: string; provider: Provider };

export function useIntegrationsReload() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['api', 'integrations'] });
}

export function Connect({
  offer: { channel, provider },
  taken,
  open,
  close,
  test,
}: {
  offer: Offer;
  taken: Integration[];
  open: boolean;
  close: () => void;
  test: (row: Integration) => void;
}) {
  const client = useQueryClient();
  const reload = useIntegrationsReload();
  const fields = credentialsOf(channel, provider);
  const lead = canLead(channel);
  const leader = taken.find((row) => row.channel === channel && row.is_primary);
  const start = {
    name: provider.name,
    identifier: slugOf(provider.name),
    primary: lead && !leader,
    credentials: {} as Record<string, string>,
    rules: null as Rules | null,
    checked: false,
  };
  const [draft, setDraft] = useState(start);
  const change = (part: Partial<typeof start>) => setDraft((now) => ({ ...now, ...part }));
  const missing = fields.filter(
    ({ name, optional }) => !optional && !draft.credentials[name]?.trim(),
  );
  const badIdentifier =
    slugProblem(draft.identifier) ??
    (taken.some(({ identifier }) => identifier === draft.identifier)
      ? 'Another integration already has this identifier.'
      : undefined);
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setDraft(start);
        close();
      }}
      title={`Connect ${provider.name}`}
      description={needsOf(provider)}
      submitLabel="Connect"
      submit={() => {
        change({ checked: true });
        if (!draft.name.trim() || badIdentifier || missing.length || !isComplete(draft.rules))
          return;
        return (async () => {
          await api('integrations', 'POST', {
            identifier: draft.identifier,
            name: draft.name.trim(),
            provider: provider.id,
            channel,
            credentials: Object.fromEntries(
              Object.entries(draft.credentials)
                .map(([name, value]) => [name, value.trim()])
                .filter(([, value]) => value),
            ),
            primary: draft.primary,
            ...(draft.rules && { conditions: writeRules(draft.rules) }),
          });
          await reload();
          const row = client
            .getQueryData<{ data: Integration[] }>(['api', 'integrations'])
            ?.data.find(({ identifier }) => identifier === draft.identifier);
          toast.success(`${draft.name.trim()} connected`, {
            action:
              row && canTest(channel)
                ? { label: 'Send a test', onClick: () => test(row) }
                : undefined,
          });
        })();
      }}
    >
      {fields.map((credential) => (
        <CredentialField
          key={credential.name}
          credential={credential}
          value={draft.credentials[credential.name] ?? ''}
          problem={
            draft.checked && missing.includes(credential)
              ? `Enter the ${credential.label.charAt(0).toLowerCase()}${credential.label.slice(1)}.`
              : undefined
          }
          onChange={(value) =>
            setDraft((now) => ({
              ...now,
              credentials: { ...now.credentials, [credential.name]: value },
            }))
          }
        />
      ))}
      <Field label="Name" error={draft.checked && !draft.name.trim() && 'Enter a name.'}>
        <Input
          autoComplete="off"
          maxLength={120}
          value={draft.name}
          onChange={(event) => {
            const name = event.target.value;
            change({
              name,
              ...(draft.identifier === slugOf(draft.name) && { identifier: slugOf(name) }),
            });
          }}
        />
      </Field>
      <Field label="Identifier" error={draft.checked && badIdentifier}>
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          value={draft.identifier}
          onChange={(event) => change({ identifier: event.target.value })}
        />
      </Field>
      {lead && (
        <Switch
          label="Use as primary"
          description={`Flare tries it first for ${kindName(channel)}.${leader ? ` It takes over from ${leader.name}.` : ''}`}
          checked={draft.primary}
          onCheckedChange={(primary) => change({ primary })}
        />
      )}
      {channel !== 'in_app' && (
        <OptionalCondition
          label="Only when a condition is true"
          description="Checked for each message, against the person it goes to."
          value={draft.rules}
          problem={
            draft.checked && !isComplete(draft.rules) ? 'Choose the value to check.' : undefined
          }
          onChange={(rules) => change({ rules })}
        />
      )}
    </FormDialog>
  );
}

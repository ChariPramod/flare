'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Checkbox } from '../ds/checkbox';
import { NumberField } from '../ds/number-field';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import { kindName } from '../workflows/steps';
import { CredentialField } from './credential-field';
import styles from './people.module.css';
import {
  draftOf,
  hasCustomCondition,
  integrationChange,
  type IntegrationDraft,
} from './integration-draft';
import { isComplete, OptionalCondition } from './optional-condition';
import { canLead, type Credential, type Integration } from './providers';

export function ChangeIntegration({
  row,
  credentials,
  open,
  replacing,
  close,
  reload,
}: {
  row: Integration;
  credentials: Credential[];
  open: boolean;
  replacing: boolean;
  close: () => void;
  reload: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(() => draftOf(row));
  const [checked, setChecked] = useState(false);
  const [seen, setSeen] = useState({ row, open });
  if (row !== seen.row || open !== seen.open) {
    setSeen({ row, open });
    if (open && !seen.open) {
      setDraft(draftOf(row));
      setChecked(false);
    }
  }
  const change = (part: Partial<IntegrationDraft>) => setDraft((now) => ({ ...now, ...part }));
  const setCredential = (name: string, value: string | null) =>
    setDraft((now) => ({ ...now, credentials: { ...now.credentials, [name]: value } }));
  const labels = new Map(credentials.map(({ name, label }) => [name, label]));
  const secrets = (
    <div className={styles.fields}>
      {credentials.map((credential) => {
        const { name, label, optional } = credential;
        const value = draft.credentials[name];
        return (
          <div key={name} className={styles.fields}>
            {value !== null && (
              <CredentialField
                credential={{ ...credential, optional: false, placeholder: 'Not changed' }}
                value={value ?? ''}
                onChange={(next) => setCredential(name, next)}
              />
            )}
            {optional && (
              <Checkbox
                label={`Remove the saved ${label.toLowerCase()}`}
                checked={value === null}
                onCheckedChange={(remove) => setCredential(name, remove === true ? null : '')}
              />
            )}
          </div>
        );
      })}
    </div>
  );
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={replacing ? `Change the credentials of ${row.name}` : `Change ${row.name}`}
      description={
        replacing
          ? 'Fill in only what you want to replace. The rest stays as it is.'
          : 'The next message already uses what you save here.'
      }
      submitLabel="Save changes"
      submit={() => {
        setChecked(true);
        if (!draft.name.trim() || !isComplete(draft.rules)) return;
        return (async () => {
          const body = integrationChange(row, draft);
          if (!Object.keys(body).length) return;
          const answer = await api<{ name: string; credentials: string[] }>(
            `platform/integrations/${row.id}`,
            'PATCH',
            body,
          );
          await reload();
          const saved = answer.credentials.map((name) => labels.get(name) ?? name);
          toast.success(`${answer.name} saved`, {
            description:
              'credentials' in body
                ? saved.length
                  ? `Credentials it has now: ${saved.join(', ')}.`
                  : 'It has no credentials of its own now.'
                : undefined,
          });
        })();
      }}
    >
      {replacing ? (
        secrets
      ) : (
        <>
          <Field label="Name" error={checked && !draft.name.trim() && 'Enter a name.'}>
            <Input
              autoComplete="off"
              maxLength={120}
              value={draft.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </Field>
          <Switch
            label="Active"
            description="An inactive integration is never used."
            checked={draft.active}
            onCheckedChange={(active) => change({ active })}
          />
          {canLead(row.channel) && (
            <Switch
              label="Primary"
              description={
                draft.active
                  ? `Flare tries it first for ${kindName(row.channel)}.`
                  : 'Only an active integration can be primary.'
              }
              checked={draft.primary && draft.active}
              disabled={!draft.active}
              onCheckedChange={(primary) => change({ primary })}
            />
          )}
          {row.channel !== 'in_app' && (
            <>
              <Field
                label="Order"
                help="From 0 to 100. The lowest number is tried first after the primary."
              >
                <NumberField
                  min={0}
                  max={100}
                  value={draft.priority}
                  onValueChange={(priority) => change({ priority: priority ?? 0 })}
                />
              </Field>
              <OptionalCondition
                label="Only when a condition is true"
                description={
                  hasCustomCondition(row)
                    ? 'It has a condition this page can’t show, and keeps it unless you write another one here.'
                    : 'Checked for each message, against the person it goes to.'
                }
                value={draft.rules}
                problem={
                  checked && !isComplete(draft.rules) ? 'Choose the value to check.' : undefined
                }
                onChange={(rules) => change({ rules })}
              />
            </>
          )}
          {credentials.length > 0 && (
            <Accordion type="single" collapsible>
              <AccordionItem value="credentials">
                <AccordionTrigger description="Fill in only what you want to replace.">
                  Credentials
                </AccordionTrigger>
                <AccordionContent>{secrets}</AccordionContent>
              </AccordionItem>
            </Accordion>
          )}
        </>
      )}
    </FormDialog>
  );
}

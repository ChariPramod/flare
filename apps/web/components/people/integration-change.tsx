'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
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
  const setCredential = (name: string, value?: string | null) =>
    setDraft((now) => ({ ...now, credentials: { ...now.credentials, [name]: value } }));
  const labels = new Map(credentials.map(({ name, label }) => [name, label]));
  const isSaved = (name: string) => Boolean(row.credentials?.includes(name));
  const isEmpty = ({ name, kind, optional }: Credential) =>
    kind !== 'switch' &&
    draft.credentials[name] !== null &&
    !draft.credentials[name]?.trim() &&
    (isSaved(name) ? draft.credentials[name] !== undefined : !optional);
  const secrets = row.credentials ? (
    <div className={styles.fields}>
      {credentials.map((credential) => (
        <SavedCredential
          key={credential.name}
          credential={credential}
          saved={isSaved(credential.name)}
          value={draft.credentials[credential.name]}
          problem={checked && isEmpty(credential)}
          onChange={(value) => setCredential(credential.name, value)}
        />
      ))}
    </div>
  ) : (
    <Banner tone="amber" title="Flare can’t read what was saved">
      Remove this integration and connect it again.
    </Banner>
  );
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={replacing ? `Change the credentials of ${row.name}` : `Change ${row.name}`}
      description={
        replacing
          ? 'Replace only what changed. The rest stays as it is.'
          : 'The next message already uses what you save here.'
      }
      submitLabel="Save changes"
      submit={() => {
        setChecked(true);
        if (!draft.name.trim() || !isComplete(draft.rules)) return;
        if (row.credentials && credentials.some(isEmpty)) return;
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
                <AccordionTrigger description="What has a value, and what may stay empty.">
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

function SavedCredential({
  credential,
  saved,
  value,
  problem,
  onChange,
}: {
  credential: Credential;
  saved: boolean;
  value: string | null | undefined;
  problem: boolean;
  onChange: (value?: string | null) => void;
}) {
  const { label, kind, optional } = credential;
  const name = `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  if (kind === 'switch')
    return (
      <CredentialField
        credential={credential}
        value={value === undefined && saved ? 'true' : (value ?? '')}
        onChange={(next) => onChange(next || (saved ? null : ''))}
      />
    );
  if (saved && typeof value !== 'string')
    return (
      <div role="group" aria-label={label} className={styles.saved}>
        <span className={styles.savedWords}>
          <strong>{label}</strong>
          <span>{value === null ? 'Removed when you save' : 'Has a value'}</span>
        </span>
        {value === null ? (
          <Button size="sm" variant="ghost" onClick={() => onChange()}>
            Keep it
          </Button>
        ) : (
          <>
            {optional && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove the ${name}`}
                onClick={() => onChange(null)}
              >
                Remove
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-label={`Replace the ${name}`}
              onClick={() => onChange('')}
            >
              Replace
            </Button>
          </>
        )}
      </div>
    );
  return (
    <div className={styles.replacing}>
      <CredentialField
        credential={credential}
        value={value ?? ''}
        problem={
          problem
            ? saved
              ? `Enter the new ${name}, or keep the saved one.`
              : `Enter the ${name}.`
            : undefined
        }
        onChange={onChange}
      />
      {saved && (
        <Button size="sm" variant="ghost" onClick={() => onChange()}>
          Keep the saved one
        </Button>
      )}
    </div>
  );
}

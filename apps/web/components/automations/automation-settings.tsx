'use client';

import { Trash2 } from 'lucide-react';
import { Button } from '../ds/button';
import { FormCard, FormSection } from '../ds/form-layout';
import { Field, Input } from '../ds/text-field';
import type { AutomationDraft } from './use-automation-draft';

export function AutomationSettings({
  draft,
  disabled,
  onDelete,
}: {
  draft: AutomationDraft;
  disabled: boolean;
  onDelete?: () => void;
}) {
  return (
    <FormCard onSubmit={(event) => event.preventDefault()}>
      <FormSection title="About" description="How your team finds this automation.">
        <Field
          label="Automation name"
          error={draft.name.trim() ? undefined : 'An automation needs a name.'}
        >
          <Input
            value={draft.name}
            maxLength={120}
            disabled={disabled}
            onChange={(event) => draft.rename(event.target.value)}
          />
        </Field>
        <Field label="Automation identifier" help="It stays the same when you publish.">
          <Input mono value={draft.row?.identifier ?? ''} readOnly />
        </Field>
      </FormSection>
      {onDelete && (
        <FormSection
          title="Delete"
          description="This also deletes its runs and results. Emails that were sent stay in your list."
        >
          <div>
            <Button
              variant="danger-outline"
              leading={<Trash2 size={16} aria-hidden="true" />}
              onClick={onDelete}
            >
              Delete automation
            </Button>
          </div>
        </FormSection>
      )}
    </FormCard>
  );
}

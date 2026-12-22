'use client';

import { TableProperties } from 'lucide-react';
import { pretty, type Workflow } from '../../lib/api';
import { Badge } from '../ds/badge';
import { Button } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { EmptyState } from '../ds/empty-state';
import { SectionCard } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { payloadFields, typeScriptOf, type PayloadField } from './payload';
import styles from './trigger-panel.module.css';

function FieldRow({ field, onEdit }: { field: PayloadField; onEdit: (stepId: string) => void }) {
  const steps = [...new Map(field.usedIn.map((step) => [step.stepId, step])).values()];
  return (
    <li className={styles.field}>
      <span className={styles.fieldHead}>
        <code>{field.path}</code>
        {field.type && <span>{field.type}</span>}
        {field.required ? (
          <Badge>Required</Badge>
        ) : field.listed ? null : (
          <Badge tone="amber">Not in the schema</Badge>
        )}
      </span>
      {field.description && <span>{field.description}</span>}
      {field.choices && <span>One of {field.choices.join(', ')}</span>}
      {steps.length > 0 && (
        <span className={styles.usedIn}>
          Used in
          {steps.map(({ stepId, name }) => (
            <TextLink key={stepId} onClick={() => onEdit(stepId)}>
              {name}
            </TextLink>
          ))}
        </span>
      )}
    </li>
  );
}

export function PayloadCard({
  workflow,
  onEdit,
  onSchema,
}: {
  workflow: Workflow;
  onEdit: (stepId: string) => void;
  onSchema: () => void;
}) {
  const fields = payloadFields(workflow);
  return (
    <SectionCard
      title="What the payload carries"
      description="A trigger that does not fit the schema is refused."
      action={
        fields.length > 0 && (
          <Button size="sm" variant="ghost" onClick={onSchema}>
            Edit schema
          </Button>
        )
      }
      data-tour="workflows-payload"
    >
      {fields.length ? (
        <>
          <ul className={styles.fieldList}>
            {fields.map((field) => (
              <FieldRow key={field.path} field={field} onEdit={onEdit} />
            ))}
          </ul>
          <div className={styles.copies}>
            <CopyButton
              labelled
              size="sm"
              label="Copy JSON Schema"
              value={pretty(workflow.payloadSchema)}
            />
            <CopyButton
              labelled
              size="sm"
              label="Copy TypeScript type"
              value={typeScriptOf(workflow)}
            />
          </div>
        </>
      ) : (
        <EmptyState
          size="compact"
          icon={<TableProperties />}
          title="Any payload is accepted"
          action={
            <Button size="sm" variant="outline" onClick={onSchema}>
              Describe the payload
            </Button>
          }
        >
          List the values your steps need, and Flare refuses a trigger that forgets one.
        </EmptyState>
      )}
    </SectionCard>
  );
}

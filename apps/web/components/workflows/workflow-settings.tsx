'use client';

import type { Workflow } from '../../lib/api';
import { FormCard, FormSection } from '../ds/form-layout';
import { Select, SelectItem } from '../ds/select';
import { Switch } from '../ds/switch';
import { TagInput } from '../ds/tag-input';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { ControlEditor } from './control-editor';

const severities = [
  ['none', 'None'],
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
] as const;

export function WorkflowSettings({
  workflow,
  raw,
  disabled,
  onChange,
  onRawChange,
}: {
  workflow: Workflow;
  raw?: string;
  disabled: boolean;
  onChange: (value: Partial<Workflow>) => void;
  onRawChange: (text: string) => void;
}) {
  return (
    <FormCard onSubmit={(event) => event.preventDefault()}>
      <FormSection title="About" description="How your team finds this workflow.">
        <Field label="Name">
          <Input
            value={workflow.name}
            maxLength={120}
            disabled={disabled}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </Field>
        <Field label="Description" optional>
          <Textarea
            value={workflow.description}
            disabled={disabled}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </Field>
        <Field label="Tags" optional>
          <TagInput
            label="Tags"
            placeholder="orders"
            validate={() => null}
            values={workflow.tags}
            disabled={disabled}
            onValuesChange={(tags) => onChange({ tags })}
          />
        </Field>
      </FormSection>
      <FormSection title="Behaviour" description="Who gets it, and whether they can turn it off.">
        <Switch
          label="Active workflow"
          description="When this is off, a trigger is refused."
          checked={workflow.active}
          disabled={disabled}
          onCheckedChange={(active) => onChange({ active })}
        />
        <Switch
          label="Critical workflow"
          description="Everybody gets it, also people who turned the channel off. It does not show on the preference page."
          checked={workflow.critical}
          disabled={disabled}
          onCheckedChange={(critical) => onChange({ critical })}
        />
        <Field label="Severity" help="Your app can show in-app messages by how urgent they are.">
          <Select
            value={workflow.severity}
            disabled={disabled}
            onValueChange={(severity) => onChange({ severity })}
          >
            {severities.map(([value, name]) => (
              <SelectItem key={value} value={value}>
                {name}
              </SelectItem>
            ))}
          </Select>
        </Field>
      </FormSection>
      <FormSection
        title="Payload"
        description="The JSON Schema of the data your app sends. A trigger that does not match is refused, and the editor offers these values in conditions."
      >
        <ControlEditor
          value={workflow.payloadSchema}
          raw={raw}
          disabled={disabled}
          height={320}
          onRawChange={onRawChange}
          onChange={(payloadSchema) => onChange({ payloadSchema })}
        />
      </FormSection>
    </FormCard>
  );
}

'use client';

import { useId, useState } from 'react';
import { useApi } from '../../lib/api';
import type { CustomField } from '../../lib/segment-rules';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Banner } from '../ds/banner';
import { NumberField } from '../ds/number-field';
import { Select, SelectItem } from '../ds/select';
import { Field, Input } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { readRules, writeRules } from '../workflows/condition';
import { ConditionFields } from '../workflows/condition-fields';
import { ControlEditor } from '../workflows/control-editor';
import styles from '../workflows/step-form.module.css';
import type { Variable } from '../workflows/steps';
import {
  branchesOf,
  eventHelp,
  isEventName,
  maxSeconds,
  possibleTargets,
  splitSeconds,
  unitSeconds,
  waitUnits,
  type Branch,
  type SequenceStep,
  type Unit,
} from './sequence';
import { EventNames } from './event-names';
import { contactCreated } from './events';
import type { AutomationDraft } from './use-automation-draft';

export type TemplateRow = {
  id: string;
  name: string;
  current_version: number;
  archived?: boolean;
};
type Props = {
  step: SequenceStep;
  draft: AutomationDraft;
  templates: TemplateRow[];
  disabled: boolean;
};

const finish = 'finish';

const contactVariables: Variable[] = [
  { path: 'contact.email', type: 'string' },
  { path: 'contact.first_name', type: 'string' },
  { path: 'contact.last_name', type: 'string' },
  { path: 'contact.unsubscribed', type: 'boolean' },
];

function LengthField({
  label,
  seconds,
  disabled,
  onChange,
}: {
  label: string;
  seconds: number;
  disabled: boolean;
  onChange: (seconds: number) => void;
}) {
  const [chosen, setChosen] = useState<Unit>(() => splitSeconds(seconds).unit);
  const fits = seconds % unitSeconds(chosen) === 0;
  const unit = fits ? chosen : splitSeconds(seconds).unit;
  const size = unitSeconds(unit);
  return (
    <Field label={label} help="Up to one year.">
      <span className={styles.length}>
        <NumberField
          min={1}
          max={Math.floor(maxSeconds / size)}
          value={seconds / size || null}
          disabled={disabled}
          onValueChange={(amount) => onChange((amount ?? 0) * size)}
        />
        <Select
          id={`${label.toLowerCase().replaceAll(' ', '-')}-unit`}
          aria-label="Unit of time"
          value={unit}
          disabled={disabled}
          onValueChange={(next) => {
            setChosen(next as Unit);
            onChange(Math.min(maxSeconds, (seconds / size) * unitSeconds(next as Unit)));
          }}
        >
          {waitUnits.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </Select>
      </span>
    </Field>
  );
}

function EmailFields({ step, draft, templates, disabled }: Props) {
  const change = (part: Partial<SequenceStep>) => draft.changeStep(step.id, part);
  const template = templates.find(({ id }) => id === step.template_id);
  const newest = Math.max(template?.current_version ?? 1, step.template_version ?? 1);
  const shown = templates.filter(({ id, archived }) => !archived || id === step.template_id);
  return (
    <>
      <Field label="From address" help="Use an address on one of your verified domains.">
        <Input
          value={step.from ?? ''}
          type="email"
          placeholder="hello@example.com"
          disabled={disabled}
          autoComplete="off"
          onChange={(event) => change({ from: event.target.value })}
        />
      </Field>
      <Field
        label="Email template"
        help={
          template ? (
            <TextLink href={`/templates/${template.id}`}>Open this template</TextLink>
          ) : (
            'It needs the link to the preference page.'
          )
        }
      >
        <Select
          value={step.template_id || undefined}
          placeholder="Choose a template"
          disabled={disabled}
          onValueChange={(id) =>
            change({
              template_id: id,
              template_version: templates.find((item) => item.id === id)?.current_version ?? 1,
            })
          }
        >
          {shown.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {template && (
        <Field
          label="Template version"
          help="The automation keeps this version when the template changes."
        >
          <Select
            value={String(step.template_version ?? 1)}
            disabled={disabled}
            onValueChange={(version) => change({ template_version: Number(version) })}
          >
            {Array.from({ length: newest }, (_, index) => newest - index).map((version) => (
              <SelectItem key={version} value={String(version)}>
                {version === template.current_version
                  ? `Version ${version} (latest)`
                  : `Version ${version}`}
              </SelectItem>
            ))}
          </Select>
        </Field>
      )}
    </>
  );
}

function ConditionPart({ step, draft, disabled }: Omit<Props, 'templates'>) {
  const custom = useApi<CustomField[]>('contact-properties');
  const raw = draft.raw[step.id];
  const rules = readRules(step.condition);
  const [open, setOpen] = useState(raw !== undefined || !rules);
  const variables: Variable[] = [
    { path: 'event.plan' },
    ...contactVariables,
    ...(custom.data ?? []).map(({ name, type }) => ({
      path: `contact.properties.${name}`,
      type,
    })),
  ];
  return (
    <>
      {rules ? (
        <ConditionFields
          value={rules}
          variables={variables}
          placeholder="event.plan"
          disabled={disabled || raw !== undefined}
          onChange={(next) => draft.setCondition(step.id, writeRules(next))}
        />
      ) : (
        <p className={styles.note}>This condition is too special for the form. Edit it below.</p>
      )}
      <p className={styles.note}>
        <code>event.…</code> is the data of the event, <code>contact.…</code> is the contact.
      </p>
      <Accordion
        type="single"
        collapsible
        value={open ? 'json' : ''}
        onValueChange={(value) => setOpen(value === 'json')}
      >
        <AccordionItem value="json">
          <AccordionTrigger description="The answer is yes when this is true.">
            Condition as JSON Logic
          </AccordionTrigger>
          <AccordionContent>
            {open && (
              <ControlEditor
                value={(step.condition as Record<string, unknown>) ?? {}}
                raw={raw}
                disabled={disabled}
                height={200}
                onRawChange={(text) => draft.setCondition(step.id, undefined, text)}
                onChange={(condition) => draft.setCondition(step.id, condition)}
              />
            )}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </>
  );
}

const targetLabels: Record<string, string> = {
  'condition:then': 'If yes, go to',
  'condition:else': 'If no, go to',
  'wait_for_event:next': 'When it arrives, go to',
  'wait_for_event:on_timeout': 'When time is up, go to',
};

function TargetField({
  step,
  branch,
  draft,
  disabled,
}: Omit<Props, 'templates'> & { branch: Branch }) {
  const definition = draft.definition!;
  return (
    <Field label={targetLabels[`${step.type}:${branch}`] ?? 'Then go to'}>
      <Select
        value={step[branch] ?? finish}
        disabled={disabled}
        onValueChange={(to) => draft.link({ from: step.id, branch }, to === finish ? null : to)}
      >
        <SelectItem value={finish}>Finish the run</SelectItem>
        {possibleTargets(definition, step.id).map(({ id, name }) => (
          <SelectItem key={id} value={id}>
            {name}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}

export function TriggerForm({ draft, disabled }: { draft: AutomationDraft; disabled: boolean }) {
  const { trigger } = draft.definition!;
  const known = useId();
  return (
    <div className={styles.fields}>
      <Field
        label="Trigger event"
        help={`A run starts for a contact each time this event arrives. ${eventHelp}`}
        error={isEventName(trigger) ? undefined : `Use a name such as signed_up. ${eventHelp}`}
      >
        <Input
          mono
          value={trigger}
          maxLength={100}
          disabled={disabled}
          spellCheck={false}
          autoCapitalize="none"
          list={known}
          onChange={(event) => draft.setTrigger(event.target.value)}
        />
      </Field>
      <EventNames id={known} />
      <p className={styles.note}>
        <code>{contactCreated}</code> arrives by itself when a contact is added. Your app sends
        every other event. <TextLink href="/automations?view=events">See all events</TextLink>
      </p>
    </div>
  );
}

export function SequenceForm(props: Props) {
  const { step, draft, disabled } = props;
  const change = (part: Partial<SequenceStep>) => draft.changeStep(step.id, part);
  const problem = draft.problems.get(step.id);
  const known = useId();
  return (
    <div className={styles.fields}>
      {problem && <Banner tone="amber">{problem}.</Banner>}
      <Field label="Step name">
        <Input
          value={step.name}
          maxLength={120}
          disabled={disabled}
          onChange={(event) => change({ name: event.target.value })}
        />
      </Field>
      {step.type === 'send_email' && <EmailFields {...props} />}
      {step.type === 'wait' && (
        <LengthField
          label="How long"
          seconds={step.seconds ?? 0}
          disabled={disabled}
          onChange={(seconds) => change({ seconds })}
        />
      )}
      {step.type === 'wait_for_event' && (
        <>
          <Field label="Event to wait for" help={eventHelp}>
            <Input
              list={known}
              mono
              value={step.event ?? ''}
              maxLength={100}
              disabled={disabled}
              spellCheck={false}
              autoCapitalize="none"
              onChange={(event) => change({ event: event.target.value })}
            />
          </Field>
          <EventNames id={known} />
          <LengthField
            label="At most"
            seconds={step.timeout_seconds ?? 0}
            disabled={disabled}
            onChange={(timeout_seconds) => change({ timeout_seconds })}
          />
        </>
      )}
      {step.type === 'condition' && <ConditionPart {...props} />}
      {branchesOf(step).map((branch) => (
        <TargetField key={branch} step={step} branch={branch} draft={draft} disabled={disabled} />
      ))}
    </div>
  );
}

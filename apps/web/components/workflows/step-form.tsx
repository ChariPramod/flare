'use client';

import { Eye } from 'lucide-react';
import { useState } from 'react';
import { hrefOf } from '../../lib/connections';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Button } from '../ds/button';
import { Segment, Segmented } from '../ds/segmented';
import { Switch } from '../ds/switch';
import { Tab, TabPanel, Tabs, TabsList } from '../ds/tabs';
import { Field, Input } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { translatedKeys } from './compiled';
import { isEmptyLogic, readSkip, writeSkip, type Mode, type Rules } from './condition';
import { ConditionFields } from './condition-fields';
import { ContentFields } from './content-fields';
import { ContentPreview } from './content-preview';
import { ControlEditor } from './control-editor';
import { objectProblem } from './json-problem';
import styles from './step-form.module.css';
import { isMessage, kindName, payloadVariables, personVariables, type Step } from './steps';
import type { WorkflowDraft } from './use-workflow-draft';

function onFailure({ type, controlValues }: Step) {
  if (type === 'http_request')
    return controlValues.continueOnFailure === true
      ? 'A failed request is recorded and the workflow goes on.'
      : 'A failed request stops the rest of the workflow.';
  return isMessage(type)
    ? 'A message that fails is recorded and the workflow goes on.'
    : 'When this step fails, the rest of the workflow stops.';
}

function JsonSection({
  title,
  description,
  startOpen,
  ...editor
}: { title: string; description: string; startOpen: boolean } & Parameters<
  typeof ControlEditor
>[0]) {
  const [open, setOpen] = useState(startOpen);
  return (
    <Accordion
      type="single"
      collapsible
      value={open ? 'json' : ''}
      onValueChange={(value) => setOpen(value === 'json')}
    >
      <AccordionItem value="json">
        <AccordionTrigger description={description}>{title}</AccordionTrigger>
        <AccordionContent>{open && <ControlEditor {...editor} />}</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

function ConditionTab({
  step,
  index,
  draft,
  disabled,
}: {
  step: Step;
  index: number;
  draft: WorkflowDraft;
  disabled: boolean;
}) {
  const { controlValues } = step;
  const key = `condition:${step.stepId}`;
  const raw = draft.raw[key];
  const unfinished = raw !== undefined && Boolean(objectProblem(raw));
  const always = isEmptyLogic(controlValues.skip);
  const read = always ? undefined : readSkip(controlValues.skip);
  const mode = read?.mode ?? 'only';
  const variables = [...payloadVariables(draft.workflow!.payloadSchema), ...personVariables];
  const firstRule: Rules = {
    join: 'and',
    rules: [{ path: variables[0]!.path, operator: 'is', value: '' }],
  };
  const write = (skip: Record<string, unknown> | undefined) => {
    const { skip: _skip, ...rest } = controlValues;
    draft.changeStep(index, { controlValues: skip ? { ...rest, skip } : rest });
  };
  return (
    <div className={styles.fields}>
      <Segmented
        block
        label="When this step runs"
        value={always ? 'always' : mode}
        disabled={disabled || unfinished}
        onValueChange={(next) => {
          if (next === 'always') write(undefined);
          else write(writeSkip(next as Mode, read ?? firstRule));
        }}
      >
        <Segment value="always">Always</Segment>
        <Segment value="only">Only if</Segment>
        <Segment value="skip">Skip if</Segment>
      </Segmented>
      {always ? (
        <p className={styles.note}>This step runs for everybody who reaches it.</p>
      ) : read ? (
        <ConditionFields
          value={read}
          variables={variables}
          disabled={disabled || unfinished}
          onChange={(next) => write(writeSkip(mode, next))}
        />
      ) : (
        <p className={styles.note}>This condition is too special for the form. Edit it below.</p>
      )}
      {unfinished && (
        <p className={styles.note}>The form is locked until the JSON below is correct.</p>
      )}
      <JsonSection
        title="Condition as JSON Logic"
        description="The step is skipped when this is true."
        startOpen={unfinished || (!always && !read)}
        value={(controlValues.skip as Record<string, unknown>) ?? {}}
        raw={raw}
        disabled={disabled}
        height={200}
        onRawChange={(text) => draft.setRaw(key, text)}
        onChange={(skip) =>
          draft.changeStep(index, { controlValues: { ...controlValues, skip } }, 'condition')
        }
      />
    </div>
  );
}

export const stepTabs = ['configure', 'content', 'conditions'] as const;
export type StepTab = (typeof stepTabs)[number];

export function StepForm({
  step,
  index,
  draft,
  tab,
  onTabChange,
  disabled,
}: {
  step: Step;
  index: number;
  draft: WorkflowDraft;
  tab: StepTab;
  onTabChange: (tab: StepTab) => void;
  disabled: boolean;
}) {
  const [previewing, setPreviewing] = useState(false);
  const workflow = draft.workflow!;
  const key = `content:${step.stepId}`;
  const raw = draft.raw[key];
  const unfinished = raw !== undefined && Boolean(objectProblem(raw));
  const texts = translatedKeys(step.controlValues);
  const example = payloadVariables(workflow.payloadSchema)[0]?.path ?? 'subscriber.firstName';
  return (
    <Tabs value={tab} onValueChange={(next) => onTabChange(next as StepTab)}>
      <TabsList label="Step settings">
        <Tab value="configure">Configure</Tab>
        <Tab value="content">Content</Tab>
        <Tab value="conditions">Conditions</Tab>
      </TabsList>
      <TabPanel value="configure" className={styles.panel}>
        <div className={styles.fields}>
          <Field label="Step name">
            <Input
              value={step.name}
              maxLength={120}
              disabled={disabled}
              onChange={(event) => draft.changeStep(index, { name: event.target.value })}
            />
          </Field>
          <Field
            label="Step identifier"
            error={draft.problem || undefined}
            help={`Later steps read its result as steps.${step.stepId || '…'}.`}
          >
            <Input
              mono
              value={step.stepId}
              maxLength={100}
              disabled={disabled}
              spellCheck={false}
              autoCapitalize="none"
              onChange={(event) => draft.changeStep(index, { stepId: event.target.value })}
            />
          </Field>
          {isMessage(step.type) && (
            <Switch
              label="Channel enabled"
              description={`Applies to every ${kindName(step.type)} step here. People can still choose for themselves.`}
              checked={workflow.preferences[step.type] ?? true}
              disabled={disabled}
              onCheckedChange={(on) =>
                draft.change({ preferences: { ...workflow.preferences, [step.type]: on } })
              }
            />
          )}
          <p className={styles.note}>{onFailure(step)}</p>
        </div>
      </TabPanel>
      <TabPanel value="content" className={styles.panel}>
        <div className={styles.fields}>
          <p className={styles.note}>
            Write <code>{`{{${example}}}`}</code> to put in a value.
            {texts.length > 0 && (
              <>
                {' '}
                {texts.length === 1 ? 'One text comes' : `${texts.length} texts come`} from your{' '}
                <TextLink
                  href={hrefOf('translation', { filter: { workflow: workflow.workflowId } })}
                >
                  translations
                </TextLink>
                .
              </>
            )}
          </p>
          {unfinished && (
            <p className={styles.note}>The form is locked until the JSON below is correct.</p>
          )}
          <ContentFields
            step={step}
            disabled={disabled || unfinished}
            onChange={(controlValues) => draft.changeStep(index, { controlValues })}
          />
          {isMessage(step.type) && (
            <Button
              variant="outline"
              size="sm"
              className={styles.preview}
              disabled={draft.invalid}
              leading={<Eye size={16} aria-hidden="true" />}
              onClick={() => setPreviewing(true)}
            >
              Preview content
            </Button>
          )}
          <JsonSection
            title="All settings as JSON"
            description="Everything this step can do, also what the form does not show."
            startOpen={unfinished}
            value={step.controlValues}
            raw={raw}
            disabled={disabled}
            onRawChange={(text) => draft.setRaw(key, text)}
            onChange={(controlValues) => draft.changeStep(index, { controlValues }, 'content')}
          />
        </div>
      </TabPanel>
      <TabPanel value="conditions" className={styles.panel}>
        <ConditionTab step={step} index={index} draft={draft} disabled={disabled} />
      </TabPanel>
      {previewing && (
        <ContentPreview workflow={workflow} index={index} onClose={() => setPreviewing(false)} />
      )}
    </Tabs>
  );
}

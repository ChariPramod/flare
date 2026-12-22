'use client';

import { useState } from 'react';
import { useAction, useApi, type Workflow, type WorkflowRow } from '../../lib/api';
import { useEditorDraft } from '../drafts';
import { toast } from '../ds/toast';
import { objectProblem } from './json-problem';
import { copyOf, insertAt, moveTo, type Step } from './steps';

type Raw = Record<string, string>;
type Draft = { workflow: Workflow; raw: Raw };
type RawKind = 'content' | 'condition';
const rawKinds: RawKind[] = ['content', 'condition'];
export const maxSteps = 30;

const sourceOf = (row: WorkflowRow): Draft => ({
  workflow: row.source_definition ?? row.definition,
  raw: {},
});

const keptRaw = (raw: Raw, steps: Step[]): Raw =>
  Object.fromEntries(
    Object.entries(raw).filter(
      ([key]) =>
        key === 'schema' ||
        steps.some(({ stepId }) => rawKinds.some((kind) => key === `${kind}:${stepId}`)),
    ),
  );

export function useWorkflowDraft(id: string) {
  const path = `workflows/${encodeURIComponent(id)}`;
  const query = useApi<WorkflowRow>(path);
  const save = useAction<WorkflowRow>(path, 'PUT');
  const draft = useEditorDraft<Draft>(
    `workflow:${id}`,
    query.data && sourceOf(query.data),
    query.isError,
  );
  const [problem, setProblem] = useState('');
  const raw = draft.value?.raw ?? {};
  const invalid = Object.values(raw).some((text) => Boolean(objectProblem(text)));
  const saving = save.isPending || draft.pending;

  const setSteps = (change: (steps: Step[]) => Step[]) =>
    draft.setValue((now) => {
      const steps = change(now.workflow.steps);
      return { workflow: { ...now.workflow, steps }, raw: keptRaw(now.raw, steps) };
    });

  const store = async () => {
    const value = draft.value;
    if (!value || saving || invalid || !draft.dirty) return;
    const finish = draft.startSaving();
    setProblem('');
    try {
      draft.saved(value, sourceOf(await save.mutateAsync(value.workflow)));
    } catch {
      return;
    } finally {
      finish();
    }
  };

  const changeStep = (index: number, value: Partial<Step>, keep?: RawKind) => {
    const steps = draft.value?.workflow.steps ?? [];
    if (
      value.stepId !== undefined &&
      steps.some((item, at) => at !== index && item.stepId === value.stepId)
    ) {
      setProblem('Each step needs a unique identifier. Your draft was kept.');
      return;
    }
    if (value.stepId !== undefined) setProblem('');
    draft.setValue((now) => {
      const before = now.workflow.steps[index]?.stepId;
      const next = { ...now.raw };
      if (value.controlValues)
        for (const kind of rawKinds) {
          const text = next[`${kind}:${before}`];
          if (kind !== keep && text !== undefined && !objectProblem(text))
            delete next[`${kind}:${before}`];
        }
      if (value.stepId !== undefined && value.stepId !== before)
        for (const kind of rawKinds) {
          const text = next[`${kind}:${before}`];
          if (text === undefined) continue;
          next[`${kind}:${value.stepId}`] = text;
          delete next[`${kind}:${before}`];
        }
      return {
        raw: next,
        workflow: {
          ...now.workflow,
          steps: now.workflow.steps.map((item, at) =>
            at === index ? { ...item, ...value } : item,
          ),
        },
      };
    });
  };

  const removeStep = (index: number) => {
    const step = draft.value?.workflow.steps[index];
    if (!step) return;
    const unfinished = Object.fromEntries(
      Object.entries(raw).filter(([key]) => key.endsWith(`:${step.stepId}`)),
    );
    setSteps((steps) => steps.filter((_, at) => at !== index));
    toast(`“${step.name}” removed`, {
      action: {
        label: 'Undo',
        onClick: () =>
          draft.setValue((now) =>
            now.workflow.steps.some(({ stepId }) => stepId === step.stepId)
              ? now
              : {
                  raw: { ...now.raw, ...unfinished },
                  workflow: {
                    ...now.workflow,
                    steps: insertAt(now.workflow.steps, index, step),
                  },
                },
          ),
      },
    });
  };

  return {
    query,
    workflow: draft.value?.workflow,
    raw,
    setRaw: (key: string, text: string) =>
      draft.setValue((now) => ({ ...now, raw: { ...now.raw, [key]: text } })),
    change: (value: Partial<Workflow>) =>
      draft.setValue((now) => ({ ...now, workflow: { ...now.workflow, ...value } })),
    changeStep,
    addStep: (index: number, step: Step) => setSteps((steps) => insertAt(steps, index, step)),
    moveStep: (from: number, to: number) => setSteps((steps) => moveTo(steps, from, to)),
    copyStep: (index: number) =>
      setSteps((steps) => insertAt(steps, index + 1, copyOf(steps[index]!))),
    removeStep,
    dirty: draft.dirty,
    invalid,
    saving,
    error: save.error ?? undefined,
    problem,
    save: store,
    discard: () => {
      draft.discard();
      save.reset();
      setProblem('');
    },
  };
}

export type WorkflowDraft = ReturnType<typeof useWorkflowDraft>;

'use client';

import { useAction, useApi } from '../../lib/api';
import { useEditorDraft } from '../drafts';
import { toast } from '../ds/toast';
import { objectProblem } from '../workflows/json-problem';
import * as sequence from './sequence';
import type { Definition, Place, SequenceStep } from './sequence';

export type Automation = {
  id: string;
  identifier: string;
  name: string;
  revision: number;
  enabled: boolean;
  draining?: boolean;
  definition: Definition;
  updated_at?: string;
  runs?: number;
};
type Draft = { name: string; definition: Definition; raw: Record<string, string> };

const sourceOf = ({ name, definition }: Automation): Draft => ({ name, definition, raw: {} });

export function useAutomationDraft(id: string) {
  const path = `automations/${id}`;
  const query = useApi<Automation>(path);
  const save = useAction<Automation>(path, 'PUT');
  const row = query.data;
  const draft = useEditorDraft<Draft>(`automation:${id}`, row && sourceOf(row), query.isError);
  const { value } = draft;
  const saving = save.isPending || draft.pending;
  const problems = value ? sequence.problemsOf(value.definition) : new Map<string, string>();
  for (const step of value?.definition.steps ?? []) {
    const text = value?.raw[step.id];
    if (text !== undefined && objectProblem(text)) problems.set(step.id, 'Correct the JSON');
  }
  const invalid = problems.size > 0 || !value?.name.trim();

  const change = (next: (definition: Definition) => Definition) =>
    draft.setValue((now) => ({ ...now, definition: next(now.definition) }));

  const store = async (enabled = row?.enabled ?? false) => {
    if (!row || !value || saving || invalid) return false;
    const finish = draft.startSaving();
    try {
      const saved = await save.mutateAsync({
        identifier: row.identifier,
        name: value.name,
        enabled,
        definition: value.definition,
      });
      draft.saved(value, sourceOf(saved));
      return true;
    } catch {
      return false;
    } finally {
      finish();
    }
  };

  const remove = (stepId: string) => {
    const before = value?.definition;
    const step = before?.steps.find((item) => item.id === stepId);
    if (!before || !step) return;
    const after = sequence.removeStep(before, stepId);
    const others = before.steps.length - after.steps.length - 1;
    change(() => after);
    toast(
      others
        ? `“${step.name}” and ${others} ${others === 1 ? 'step' : 'steps'} after it removed`
        : `“${step.name}” removed`,
      { action: { label: 'Undo', onClick: () => change(() => before) } },
    );
  };

  return {
    query,
    row,
    name: value?.name ?? '',
    definition: value?.definition,
    raw: value?.raw ?? {},
    problems,
    invalid,
    dirty: draft.dirty,
    saving,
    error: save.error ?? undefined,
    rename: (name: string) => draft.setValue((now) => ({ ...now, name })),
    setTrigger: (trigger: string) => change((now) => ({ ...now, trigger })),
    changeStep: (stepId: string, part: Partial<SequenceStep>) =>
      change((now) => sequence.changeStep(now, stepId, part)),
    setCondition: (stepId: string, condition: unknown, text?: string) =>
      draft.setValue((now) => {
        const { [stepId]: _old, ...raw } = now.raw;
        return {
          ...now,
          raw: text === undefined ? raw : { ...raw, [stepId]: text },
          definition:
            condition === undefined
              ? now.definition
              : sequence.changeStep(now.definition, stepId, { condition }),
        };
      }),
    link: (place: Place, to: string | null) => change((now) => sequence.linkTo(now, place, to)),
    insert: (place: Place, step: SequenceStep) =>
      change((now) => sequence.insertStep(now, place, step)),
    moveUp: (stepId: string) => change((now) => sequence.moveUp(now, stepId)),
    replace: (definition: Definition) => change(() => definition),
    remove,
    save: store,
    discard: () => {
      draft.discard();
      save.reset();
    },
  };
}

export type AutomationDraft = ReturnType<typeof useAutomationDraft>;

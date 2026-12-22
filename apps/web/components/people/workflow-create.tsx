'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Button } from '../ds/button';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { Field, Input } from '../ds/text-field';
import { focusFirstField } from '../first-field';
import { ProblemBanner } from '../sending-parts';
import styles from './people.module.css';
import { slugOf, slugProblem } from './slug';
import { starters } from './workflow-starters';

const nothing = { starter: 'blank', name: '', identifier: '', checked: false };

export function CreateWorkflow({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const create = useAction<WorkflowRow>('workflows', 'POST', false, {
    successMessage: 'Workflow created',
  });
  const [draft, setDraft] = useState(nothing);
  const change = (part: Partial<typeof nothing>) => setDraft((now) => ({ ...now, ...part }));
  const rename = (name: string) =>
    change({
      name,
      ...(draft.identifier === slugOf(draft.name) && { identifier: slugOf(name) }),
    });
  const problems = draft.checked
    ? {
        name: draft.name.trim() ? undefined : 'Enter a name.',
        identifier: slugProblem(draft.identifier),
      }
    : {};
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    change({ checked: true });
    const form = event.currentTarget;
    if (!draft.name.trim() || slugProblem(draft.identifier)) {
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    create.mutate(
      {
        steps: [],
        ...starters.find(({ id }) => id === draft.starter)?.definition,
        workflowId: draft.identifier,
        name: draft.name.trim(),
      },
      { onSuccess: (row) => router.push(hrefOf('workflow', { id: row.identifier })) },
    );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        if (next) {
          setDraft(nothing);
          create.reset();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent aria-busy={create.isPending || undefined} onOpenAutoFocus={focusFirstField}>
        <DialogHeader
          title="Create workflow"
          description="Name it and choose where to start. You change every step in the editor."
          closeDisabled={create.isPending}
        />
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Workflow name" error={problems.name}>
                <Input
                  autoComplete="off"
                  maxLength={120}
                  placeholder="Welcome new users"
                  value={draft.name}
                  onChange={(event) => rename(event.target.value)}
                />
              </Field>
              <Field
                label="Identifier"
                error={problems.identifier}
                help="Your product triggers the workflow with this. It can’t change later."
              >
                <Input
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.identifier}
                  onChange={(event) => change({ identifier: event.target.value })}
                />
              </Field>
              <ChoiceCards
                label="Start from"
                value={draft.starter}
                onValueChange={(starter) => change({ starter })}
              >
                {starters.map(({ id, title, description }) => (
                  <ChoiceCard key={id} value={id} title={title} description={description} />
                ))}
              </ChoiceCards>
              <ProblemBanner title="The workflow was not created" error={create.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={create.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Create workflow
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

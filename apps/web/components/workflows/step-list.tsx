'use client';

import { Plus, Zap } from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import { StepCard, type StepActions } from './step-card';
import styles from './step-list.module.css';
import type { Step } from './steps';

export function StepList({
  id,
  steps,
  editable,
  full,
  actions,
  onCode,
}: {
  id: string;
  steps: Step[];
  editable: boolean;
  full: boolean;
  actions: StepActions;
  onCode: () => void;
}) {
  const canAdd = editable && !full;
  return (
    <ol className={styles.list} aria-label="Steps">
      <li className={styles.trigger}>
        <Zap size={16} aria-hidden="true" />
        <span>
          Your app triggers <code>{id}</code>
        </span>
        <Button size="xs" variant="ghost" onClick={onCode}>
          Get the code
        </Button>
      </li>
      {canAdd && (
        <li className={styles.between}>
          {steps.length ? (
            <IconButton
              label="Add step at start"
              size="sm"
              variant="outline"
              onClick={() => actions.add(0)}
            >
              <Plus size={16} aria-hidden="true" />
            </IconButton>
          ) : (
            <Button
              variant="outline"
              leading={<Plus size={16} aria-hidden="true" />}
              onClick={() => actions.add(0)}
            >
              Add first step
            </Button>
          )}
        </li>
      )}
      {steps.map((step, index) => (
        <li key={step.stepId || index} className={styles.step}>
          <StepCard
            step={step}
            index={index}
            count={steps.length}
            selected={false}
            editable={editable}
            full={full}
            actions={actions}
          />
          {canAdd && (
            <span className={styles.between}>
              <IconButton
                label={`Add step after ${step.name}`}
                size="sm"
                variant="outline"
                onClick={() => actions.add(index + 1)}
              >
                <Plus size={16} aria-hidden="true" />
              </IconButton>
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

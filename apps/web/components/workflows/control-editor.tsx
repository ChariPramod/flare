'use client';

import { pretty } from '../../lib/api';
import { JsonEditor } from '../json-editor';
import styles from './step-form.module.css';
import { jsonProblem, objectProblem } from './json-problem';

export function ControlEditor({
  value,
  raw,
  onRawChange,
  onChange,
  disabled,
  height,
}: {
  value: Record<string, unknown>;
  raw?: string;
  onRawChange: (text: string) => void;
  onChange: (value: Record<string, unknown>) => void;
  disabled: boolean;
  height?: number;
}) {
  const text = raw ?? pretty(value);
  const wrongKind = !jsonProblem(text) && objectProblem(text);
  return (
    <div>
      <JsonEditor
        value={text}
        readOnly={disabled}
        height={height}
        onChange={(next) => {
          if (next === text) return;
          onRawChange(next);
          if (!objectProblem(next)) onChange(JSON.parse(next) as Record<string, unknown>);
        }}
      />
      {wrongKind && (
        <p role="alert" className={styles.wrong}>
          {wrongKind}
        </p>
      )}
    </div>
  );
}

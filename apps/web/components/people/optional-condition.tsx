'use client';

import type { ReactNode } from 'react';
import { Switch } from '../ds/switch';
import { type Rules } from '../workflows/condition';
import { ConditionFields } from '../workflows/condition-fields';
import { personVariables } from '../workflows/steps';
import styles from './people.module.css';

const first: Rules = { join: 'and', rules: [{ path: '', operator: 'is', value: '' }] };
export const isComplete = (rules: Rules | null) =>
  !rules || rules.rules.every(({ path }) => path.trim());

export function OptionalCondition({
  label,
  description,
  value,
  problem,
  onChange,
}: {
  label: string;
  description: ReactNode;
  value: Rules | null;
  problem?: string;
  onChange: (rules: Rules | null) => void;
}) {
  return (
    <div className={styles.fields}>
      <Switch
        label={label}
        description={description}
        checked={Boolean(value)}
        error={problem}
        onCheckedChange={(on) => onChange(on ? first : null)}
      />
      {value && (
        <ConditionFields
          value={value}
          onChange={onChange}
          variables={personVariables}
          disabled={false}
        />
      )}
    </div>
  );
}

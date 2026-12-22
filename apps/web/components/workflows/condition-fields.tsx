'use client';

import { Plus, X } from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import { Combobox } from '../ds/combobox';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import { Input } from '../ds/text-field';
import {
  operators,
  takesValue,
  toLiteral,
  type Join,
  type Operator,
  type Rule,
  type Rules,
} from './condition';
import styles from './condition-fields.module.css';
import type { Variable } from './steps';

const valueType = (rule: Rule, variables: Variable[]) =>
  variables.find(({ path }) => path === rule.path)?.type ??
  (typeof rule.value === 'number' || typeof rule.value === 'boolean'
    ? typeof rule.value
    : undefined);

export function ConditionFields({
  value: { join, rules },
  onChange,
  variables,
  placeholder = 'payload.plan',
  disabled,
}: {
  value: Rules;
  onChange: (rules: Rules) => void;
  variables: Variable[];
  placeholder?: string;
  disabled: boolean;
}) {
  const setRule = (index: number, change: Partial<Rule>) =>
    onChange({
      join,
      rules: rules.map((rule, at) => (at === index ? { ...rule, ...change } : rule)),
    });
  return (
    <div className={styles.rules}>
      {rules.map((rule, index) => {
        const position = index + 1;
        const type = valueType(rule, variables);
        const options = [
          ...variables.map(({ path }) => ({ value: path, label: path })),
          ...(rule.path && !variables.some(({ path }) => path === rule.path)
            ? [{ value: rule.path, label: rule.path }]
            : []),
        ];
        return (
          <div
            key={index}
            role="group"
            aria-label={`Condition ${position}`}
            className={styles.rule}
          >
            {index > 0 && <span className={styles.join}>{join}</span>}
            <div className={styles.line}>
              <Combobox
                label={`Value to check in condition ${position}`}
                placeholder={placeholder}
                options={options}
                value={rule.path || null}
                disabled={disabled}
                empty="Type the name of a value"
                createWord="Use"
                onCreate={(path) => setRule(index, { path })}
                onValueChange={(path) => setRule(index, { path })}
              />
              {rules.length > 1 && (
                <IconButton
                  label={`Remove condition ${position}`}
                  size="sm"
                  disabled={disabled}
                  onClick={() => onChange({ join, rules: rules.filter((_, at) => at !== index) })}
                >
                  <X size={16} aria-hidden="true" />
                </IconButton>
              )}
            </div>
            <div className={styles.line}>
              <Select
                aria-label={`Comparison in condition ${position}`}
                className={styles.operator}
                value={rule.operator}
                disabled={disabled}
                onValueChange={(operator) => setRule(index, { operator: operator as Operator })}
              >
                {operators.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </Select>
              {takesValue(rule.operator) && (
                <Input
                  aria-label={`Expected value in condition ${position}`}
                  placeholder={type === 'boolean' ? 'true' : 'pro'}
                  value={String(rule.value ?? '')}
                  disabled={disabled}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) =>
                    setRule(index, { value: toLiteral(event.target.value, type) })
                  }
                />
              )}
            </div>
          </div>
        );
      })}
      <div className={styles.foot}>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          leading={<Plus size={16} aria-hidden="true" />}
          onClick={() =>
            onChange({ join, rules: [...rules, { path: '', operator: 'is', value: '' }] })
          }
        >
          Add a condition
        </Button>
        {rules.length > 1 && (
          <Segmented
            size="sm"
            label="How the conditions work together"
            value={join}
            disabled={disabled}
            onValueChange={(next) => onChange({ join: next as Join, rules })}
          >
            <Segment value="and">All</Segment>
            <Segment value="or">Any</Segment>
          </Segmented>
        )}
      </div>
    </div>
  );
}

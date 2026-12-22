'use client';
import { useState } from 'react';
import { Button } from '../../ds/button';
import { Select, SelectItem } from '../../ds/select';
import { Field, Input } from '../../ds/text-field';
import styles from './console.module.css';
import { slotKey, type Parameter } from './openapi';

const unset = '__unset__';
const few = 4;

export function ParameterFields({
  parameters,
  values,
  missing,
  onChange,
}: {
  parameters: Parameter[];
  values: Record<string, string>;
  missing: string[];
  onChange: (key: string, value: string) => void;
}) {
  const [all, setAll] = useState(false);
  const first = parameters.filter((one) => one.required || values[slotKey(one)]);
  const rest = parameters.filter((one) => !first.includes(one));
  const shown = all || rest.length <= few ? rest : rest.slice(0, few);
  if (!parameters.length) return null;
  return (
    <section aria-label="Parameters" className={styles.block}>
      <div className={styles.heading}>
        <h4>Parameters</h4>
        {rest.length > few && (
          <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${parameters.length}`}
          </Button>
        )}
      </div>
      <div className={styles.fields}>
        {parameters
          .filter((one) => first.includes(one) || shown.includes(one))
          .map((one) => (
            <ParameterField
              key={slotKey(one)}
              parameter={one}
              value={values[slotKey(one)] ?? ''}
              missing={missing.includes(slotKey(one))}
              onChange={(value) => onChange(slotKey(one), value)}
            />
          ))}
      </div>
    </section>
  );
}

function ParameterField({
  parameter: { name, required, help, kind, choices, hint, place },
  value,
  missing,
  onChange,
}: {
  parameter: Parameter;
  value: string;
  missing: boolean;
  onChange: (value: string) => void;
}) {
  const options = kind === 'boolean' ? ['true', 'false'] : choices;
  const about = [
    required && 'Required.',
    place === 'header' && 'A header.',
    help && `${help.replaceAll('`', '')}.`.replace('..', '.'),
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Field
      label={name}
      help={about || undefined}
      error={missing ? 'This endpoint needs a value here.' : undefined}
    >
      {options.length ? (
        <Select
          value={value || unset}
          onValueChange={(next) => onChange(next === unset ? '' : next)}
        >
          <SelectItem value={unset}>Not sent</SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </Select>
      ) : (
        <Input
          autoComplete="off"
          spellCheck={false}
          inputMode={kind === 'number' ? 'numeric' : undefined}
          placeholder={hint}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

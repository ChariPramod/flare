'use client';
import { useRef, useState } from 'react';
import { Field, Input, type InputProps } from '../ds/text-field';
import { FieldMenu, insertAtCursor, noRoom } from './field-menu';

export function PersonalField({
  label,
  help,
  fields,
  value,
  maxLength,
  onValueChange,
  readOnly,
  ...rest
}: Omit<InputProps, 'value' | 'onChange' | 'trailing' | 'ref'> & {
  label: string;
  help?: string;
  fields: string[];
  value: string;
  maxLength: number;
  onValueChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [full, setFull] = useState(false);
  const pick = (name: string) => {
    const next = insertAtCursor(input.current!, name);
    setFull(next === null);
    if (next !== null) onValueChange(next);
  };
  return (
    <Field label={label} help={help} error={full ? noRoom(maxLength) : undefined}>
      <Input
        {...rest}
        ref={input}
        value={value}
        maxLength={maxLength}
        readOnly={readOnly}
        onChange={(event) => {
          setFull(false);
          onValueChange(event.target.value);
        }}
        trailing={!readOnly && <FieldMenu fields={fields} onPick={pick} />}
      />
    </Field>
  );
}

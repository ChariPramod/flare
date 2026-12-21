'use client';
import { useRef, useState } from 'react';
import { Field } from '../ui';
import { FieldMenu, insertAtCursor, noRoom, useContactFields } from './field-menu';
import styles from './email-builder.module.css';

export function SubjectField({
  label,
  value,
  onChange,
  readOnly = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { names } = useContactFields();
  const [full, setFull] = useState(false);
  return (
    <div className={styles.subject}>
      <Field label={label} error={full ? noRoom(998) : undefined}>
        <input
          ref={input}
          name="subject"
          required
          maxLength={998}
          value={value}
          readOnly={readOnly}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
          onChange={(event) => {
            setFull(false);
            onChange(event.target.value);
          }}
        />
      </Field>
      {!readOnly && (
        <FieldMenu
          className="button"
          fields={names}
          onPick={(name) => {
            const next = insertAtCursor(input.current!, name);
            setFull(next === null);
            if (next !== null) onChange(next);
          }}
        />
      )}
    </div>
  );
}

'use client';
import { useContactFields } from './field-menu';
import { PersonalField } from './personal-field';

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
  const { names } = useContactFields();
  return (
    <PersonalField
      label={label}
      name="subject"
      required
      help="Phones show about the first 40 characters."
      maxLength={998}
      value={value}
      readOnly={readOnly}
      fields={names}
      placeholder="What this email is about"
      onValueChange={onChange}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.preventDefault();
      }}
    />
  );
}

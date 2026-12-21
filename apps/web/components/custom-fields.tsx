'use client';

export type CustomFieldRow = { id: string; name: string; type: string; fallback?: unknown };
export const fieldTypes: Record<string, string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
};

export function customInput(name: string, type: string, value: unknown, disabled = false) {
  const text = value === null || value === undefined ? '' : String(value);
  if (type === 'boolean')
    return (
      <select name={name} defaultValue={text} disabled={disabled}>
        <option value="">Not set</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  const calendar = type === 'date' && /^(\d{4}-\d{2}-\d{2})?$/.test(text);
  return (
    <input
      name={name}
      type={calendar ? 'date' : type === 'number' ? 'number' : 'text'}
      step={type === 'number' ? 'any' : undefined}
      maxLength={type === 'string' ? 4000 : undefined}
      defaultValue={text}
      disabled={disabled}
    />
  );
}

export function readCustomValue(type: string, input: FormDataEntryValue | null) {
  const text = String(input ?? '');
  if (!text.trim()) return null;
  if (type === 'boolean') return text === 'true';
  if (type !== 'number') return text;
  const number = Number(text);
  if (!Number.isFinite(number)) throw new Error(`“${text}” is not a number.`);
  return number;
}

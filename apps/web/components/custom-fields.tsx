'use client';

import { Select, SelectItem } from './ds/select';
import { Input } from './ds/text-field';

export type CustomFieldRow = { id: string; name: string; type: string; fallback?: unknown };
export const fieldTypes: Record<string, string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
};

const calendarDay = /^(\d{4}-\d{2}-\d{2})?$/;
const unset = 'unset';

export const customText = (value: unknown) =>
  value === null || value === undefined ? '' : String(value);

export function showCustomValue(value: unknown) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return value.toLocaleString('en');
  return customText(value) || '–';
}

export function CustomValueInput({
  type,
  value,
  onValueChange,
}: {
  type: string;
  value: string;
  onValueChange: (value: string) => void;
}) {
  if (type === 'boolean')
    return (
      <Select
        value={value || unset}
        onValueChange={(next) => onValueChange(next === unset ? '' : next)}
      >
        <SelectItem value={unset}>Not set</SelectItem>
        <SelectItem value="true">Yes</SelectItem>
        <SelectItem value="false">No</SelectItem>
      </Select>
    );
  return (
    <Input
      type={type === 'date' && calendarDay.test(value) ? 'date' : 'text'}
      inputMode={type === 'number' ? 'decimal' : undefined}
      mono={type === 'number'}
      maxLength={type === 'string' ? 4000 : undefined}
      autoComplete="off"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}

export function customProblem(type: string, text: string) {
  if (type !== 'number' || !text.trim() || Number.isFinite(Number(text))) return '';
  return `“${text}” is not a number.`;
}

export function readCustomValue(type: string, text: string) {
  if (!text.trim()) return null;
  if (type === 'boolean') return text === 'true';
  return type === 'number' ? Number(text) : text;
}

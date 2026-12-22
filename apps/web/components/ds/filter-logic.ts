import type { ReactNode } from 'react';

export type FilterChoice = { value: string; label: string };
export type FilterField = {
  id: string;
  label: string;
  icon?: ReactNode;
  operators?: FilterChoice[];
  options?: FilterChoice[];
  unit?: string;
  inputMode?: 'text' | 'decimal';
};
export type Filter = { id: string; field: string; operator: string; values: string[] };

export const usualOperators: FilterChoice[] = [
  { value: 'is', label: 'is' },
  { value: 'is-not', label: 'is not' },
];
export const operatorsOf = (field: FilterField) => field.operators ?? usualOperators;

export function newFilter(field: FilterField, taken: Filter[]): Filter {
  let number = 1;
  while (taken.some(({ id }) => id === `${field.id}-${number}`)) number++;
  return {
    id: `${field.id}-${number}`,
    field: field.id,
    operator: operatorsOf(field)[0]!.value,
    values: [],
  };
}

export function valueText({ options, unit = '' }: FilterField, values: string[]) {
  if (!values.length) return 'Choose';
  const [first, ...more] = values.map(
    (value) => options?.find((option) => option.value === value)?.label ?? `${value}${unit}`,
  );
  return more.length ? `${first} +${more.length}` : first!;
}

import type { ReactNode } from 'react';

export type Option = {
  value: string;
  label: string;
  hint?: ReactNode;
  icon?: ReactNode;
  group?: string;
  keywords?: string;
  disabled?: boolean;
};

export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

export function filterOptions(options: Option[], query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return options.filter((option) => {
    const text = fold(`${option.label} ${option.keywords ?? ''}`);
    return words.every((word) => text.includes(word));
  });
}

export function matchAt(label: string, query: string) {
  const [word] = fold(query).split(/\s+/);
  const plain = [...label].map((letter) => fold(letter) || letter);
  if (!word || plain.some((letter) => letter.length !== 1)) return null;
  const start = plain.join('').indexOf(word);
  return start < 0 ? null : ([start, start + word.length] as const);
}

export function groupOptions(options: Option[]) {
  const groups = new Map<string, Option[]>();
  for (const option of options) {
    const name = option.group ?? '';
    groups.set(name, [...(groups.get(name) ?? []), option]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}

export function stepOption(
  options: { disabled?: boolean }[],
  from: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
) {
  const open = options.flatMap((option, index) => (option.disabled ? [] : [index]));
  if (!open.length) return -1;
  if (key === 'Home') return open[0]!;
  if (key === 'End') return open.at(-1)!;
  if (key === 'ArrowDown') return open.find((index) => index > from) ?? open[0]!;
  return open.findLast((index) => index < from) ?? open.at(-1)!;
}

export function toggleValue(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export function chooseAll(values: string[], options: Option[]) {
  const added = options.filter(({ value, disabled }) => !disabled && !values.includes(value));
  return [...values, ...added.map(({ value }) => value)];
}

export type NumberRules = { min?: number; max?: number; step?: number };

export const decimalsOf = (step: number) => String(step).split('.')[1]?.length ?? 0;

export function fitNumber(
  value: number,
  { min = -Infinity, max = Infinity, step = 1 }: NumberRules,
) {
  const inside = Math.min(Math.max(value, min), max);
  return Number(inside.toFixed(decimalsOf(step)));
}

export function stepNumber(value: number | null, by: number, rules: NumberRules) {
  const { min = 0, step = 1 } = rules;
  if (value === null) return fitNumber(min, rules);
  const steps = Number((value / step).toFixed(6));
  const between = !Number.isInteger(steps);
  const from = between ? (by > 0 ? Math.floor(steps) : Math.ceil(steps)) : steps;
  return fitNumber((from + by) * step, rules);
}

export function parseNumber(text: string) {
  const plain = text.replace(/[\s,_\u202f\u00a0]/g, '').replace(/^\u2212/, '-');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : null;
}

export function showNumber(value: number | null, step = 1) {
  if (value === null) return '';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: decimalsOf(step) }).format(value);
}

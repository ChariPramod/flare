export type NumberStyle = {
  axis: (value: number) => string;
  tooltip: (value: number) => string;
  full: (value: number) => string;
  whole: boolean;
};

const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const oneDecimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const compactFrom = 10_000;
const day = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const shortDay = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const signed = (text: string) =>
  /[1-9]/.test(text) ? text.replace('-', '−') : text.replace('-', '');

export const formatFull = (value: number) => signed(plain.format(value));
export const formatAxis = (value: number) => signed(compact.format(value));
export const formatTooltip = (value: number) =>
  Math.abs(value) < compactFrom ? formatFull(value) : formatAxis(value);
export const formatRate = (value: number) =>
  value === 100 ? '100%' : `${signed(oneDecimal.format(value))}%`;
export const formatDay = (value: string | Date) => day.format(new Date(value));
export const formatShortDay = (value: string | Date) => shortDay.format(new Date(value));

export const counts: NumberStyle = {
  axis: formatAxis,
  tooltip: formatTooltip,
  full: formatFull,
  whole: true,
};
export const rates: NumberStyle = {
  axis: (value) => `${formatAxis(value)}%`,
  tooltip: formatRate,
  full: formatRate,
  whole: false,
};

export function changeFrom(value: number, before: number | undefined) {
  return before ? ((value - before) / before) * 100 : null;
}

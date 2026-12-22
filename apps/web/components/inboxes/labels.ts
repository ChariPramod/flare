export type AppliedLabel = { id: string; name: string; color: string };

export const labelColors: [string, string][] = [
  ['Pink', '#E93D82'],
  ['Red', '#E5484D'],
  ['Orange', '#F76B15'],
  ['Yellow', '#FFC53D'],
  ['Green', '#46A758'],
  ['Teal', '#12A594'],
  ['Blue', '#0090FF'],
  ['Indigo', '#3E63DD'],
  ['Purple', '#8E4EC6'],
  ['Grey', '#8D8D8D'],
];

export function nextColor(labels: { color: string }[]) {
  const used = new Set(labels.map((label) => label.color.toUpperCase()));
  return (labelColors.find(([, color]) => !used.has(color)) ?? labelColors[labels.length % 10]!)[1];
}

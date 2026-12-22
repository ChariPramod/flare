export type Box = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };

const gap = 16;
const edge = 16;

export function boxOf(element: Element, view: Size, room = 6): Box | null {
  const rect = element.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  const left = Math.max(4, rect.left - room);
  const top = Math.max(4, rect.top - room);
  const right = Math.min(view.width - 4, rect.right + room);
  const bottom = Math.min(view.height - 4, rect.bottom + room);
  if (right - left < 8 || bottom - top < 8) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  Boolean(
    a &&
    b &&
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5,
  );

const n = (value: number) => Math.round(value * 10) / 10;
function rounded({ x, y, width, height }: Box, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  return [
    `M${n(x + r)} ${n(y)}`,
    `H${n(x + width - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + width)} ${n(y + r)}`,
    `V${n(y + height - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + width - r)} ${n(y + height)}`,
    `H${n(x + r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + height - r)}`,
    `V${n(y + r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}Z`,
  ].join('');
}

export function veilPath(view: Size, holes: [Box | null, Box | null], radius = 14) {
  const closed = { x: view.width / 2, y: view.height / 2, width: 0, height: 0 };
  return [
    `M0 0H${view.width}V${view.height}H0Z`,
    ...holes.map((hole) => rounded(hole ?? closed, radius)),
  ].join('');
}

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, Math.max(low, value)));

export function placeCard(target: Box | null, card: Size, view: Size): { x: number; y: number } {
  const most = { x: view.width - card.width - edge, y: view.height - card.height - edge };
  if (!target)
    return { x: Math.max(edge, (view.width - card.width) / 2), y: Math.max(edge, most.y / 2) };
  const alongX = clamp(target.x + target.width / 2 - card.width / 2, edge, most.x);
  const alongY = clamp(target.y, edge, most.y);
  const right = target.x + target.width + gap;
  if (right <= most.x) return { x: right, y: alongY };
  const below = target.y + target.height + gap;
  if (below <= most.y) return { x: alongX, y: below };
  const left = target.x - gap - card.width;
  if (left >= edge) return { x: left, y: alongY };
  const above = target.y - gap - card.height;
  if (above >= edge) return { x: alongX, y: above };
  return { x: Math.max(edge, most.x - edge), y: Math.max(edge, most.y - edge) };
}

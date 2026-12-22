export type Box = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Corner = 'bottom-right' | 'top-right' | 'bottom-left';

const gap = 12;
const edge = 16;
const enough = 90000;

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

export function veilPath(view: Size, holes: (Box | null)[], radius = 14) {
  return [
    `M0 0H${view.width}V${view.height}H0Z`,
    ...holes.flatMap((hole) => (hole ? [rounded(hole, radius)] : [])),
  ].join('');
}

const area = (box: Box | null) => (box ? box.width * box.height : 0);

export function clearOf(box: Box, card: Box): Box | null {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const cardRight = card.x + card.width + gap;
  const cardBottom = card.y + card.height + gap;
  if (right <= card.x - gap || bottom <= card.y - gap || box.x >= cardRight || box.y >= cardBottom)
    return box;
  return [
    { ...box, height: card.y - gap - box.y },
    { ...box, width: card.x - gap - box.x },
    { ...box, x: cardRight, width: right - cardRight },
    { ...box, y: cardBottom, height: bottom - cardBottom },
  ]
    .filter(({ width, height }) => width >= 40 && height >= 24)
    .reduce<Box | null>((best, part) => (area(part) > area(best) ? part : best), null);
}

export function layoutOf(
  target: Box | null,
  card: Size,
  view: Size,
): { corner: Corner; shown: Box | null } {
  if (!target) return { corner: 'bottom-right', shown: null };
  const right = view.width - card.width - edge;
  const bottom = view.height - card.height - edge;
  const corners: [Corner, number, number][] = [
    ['bottom-right', right, bottom],
    ['top-right', right, edge],
    ['bottom-left', edge, bottom],
  ];
  const tries = corners.map(([corner, x, y]) => ({
    corner,
    shown: clearOf(target, { x, y, ...card }),
  }));
  return (
    tries.find(({ shown }) => area(shown) >= Math.min(area(target) * 0.4, enough)) ??
    tries.reduce((best, one) => (area(one.shown) > area(best.shown) ? one : best))
  );
}

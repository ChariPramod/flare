import {
  branchesOf,
  targetAt,
  treesOf,
  triggerId,
  type Definition,
  type Path,
  type Place,
  type Tree,
} from './sequence';

export const cardWidth = 304;
export const triggerHeight = 56;
const slot = cardWidth + 32;
const lineGap = 48;
const forkGap = 92;
const bus = 18;

type Point = [x: number, y: number];
export type Wire = {
  place: Place;
  points: Point[];
  label?: { text: string; x: number; y: number };
  add: { x: number; y: number };
  ends: boolean;
};
export type Box = { x: number; y: number; height: number };

export const endSize = { width: 64, height: 28 };

export function layoutOf(definition: Definition, heightOf: (id: string) => number) {
  const { main, loose } = treesOf(definition);
  const boxes = new Map<string, Box>();
  const steps = new Map(definition.steps.map((step) => [step.id, step]));
  const gapBelow = (id: string | null) =>
    id !== null && branchesOf(steps.get(id)!).length > 1 ? forkGap : lineGap;
  const bottomOf = (from: string | null, seen: string[]): number =>
    from === null ? triggerHeight : topOf(from, seen) + heightOf(from);
  const tops = new Map<string, number>();
  const topOf = (id: string, seen: string[] = []): number => {
    const known = tops.get(id);
    if (known !== undefined) return known;
    if (seen.includes(id)) return 0;
    const from: (string | null)[] = [
      ...(definition.entry === id ? [null] : []),
      ...definition.steps
        .filter((step) => branchesOf(step).some((branch) => step[branch] === id))
        .map((step) => step.id),
    ];
    const top = from.length
      ? Math.max(...from.map((parent) => bottomOf(parent, [...seen, id]) + gapBelow(parent)))
      : 0;
    tops.set(id, top);
    return top;
  };

  const lanes = new Map<Path, number>();
  const slotsOf = ({ paths }: Tree): number =>
    Math.max(
      1,
      paths.reduce((sum, { tree }) => sum + (tree ? slotsOf(tree) : 1), 0),
    );
  const settle = (tree: Tree, left: number): number => {
    let at = left;
    const centres = tree.paths.map((path) => {
      const centre = path.tree ? settle(path.tree, at) : at + slot / 2;
      at += path.tree ? slotsOf(path.tree) * slot : slot;
      lanes.set(path, centre);
      return centre;
    });
    const centre = (centres[0]! + centres.at(-1)!) / 2;
    const { id } = tree.step;
    boxes.set(id, { x: centre - cardWidth / 2, y: topOf(id), height: heightOf(id) });
    return centre;
  };

  const centre = main.tree ? settle(main.tree, 0) : slot / 2;
  let right = (main.tree ? slotsOf(main.tree) : 1) * slot;
  boxes.set(triggerId, { x: centre - cardWidth / 2, y: 0, height: triggerHeight });
  for (const tree of loose) {
    settle(tree, right);
    right += slotsOf(tree) * slot;
  }

  const wires: Wire[] = [];
  const draw = (path: Path, forked: boolean) => {
    const { place, label, tree, joins } = path;
    const from = boxes.get(place.from ?? triggerId)!;
    const x = from.x + cardWidth / 2;
    const y = from.y + from.height;
    const lane = lanes.get(path) ?? x;
    const target = targetAt(definition, place);
    const box = target === null ? undefined : boxes.get(target);
    const down = y + (forked ? forkGap : lineGap);
    const points: Point[] = [[x, y]];
    if (lane !== x) points.push([x, y + bus], [lane, y + bus]);
    if (joins && box) {
      const goal = box.x + cardWidth / 2;
      if (goal !== lane) points.push([lane, box.y - 10], [goal, box.y - 10]);
      points.push([goal, box.y]);
    } else points.push([lane, box ? box.y : down]);
    wires.push({
      place,
      points,
      label: label ? { text: label, x: lane, y: y + bus + 16 } : undefined,
      add: { x: lane, y: forked ? y + 66 : y + lineGap / 2 },
      ends: !box,
    });
    if (tree) tree.paths.forEach((next) => draw(next, tree.paths.length > 1));
  };
  draw(main, false);
  for (const tree of loose) tree.paths.forEach((path) => draw(path, tree.paths.length > 1));
  const bottom = Math.max(
    ...[...boxes.values()].map(({ y, height }) => y + height),
    ...wires.map(({ points }) => points.at(-1)![1]),
  );
  return { boxes, wires, width: right, height: bottom + endSize.height };
}

export function wirePath(points: Point[], radius = 10) {
  return points
    .map(([x, y], index) => {
      if (!index) return `M${x} ${y}`;
      const next = points[index + 1];
      if (!next) return `L${x} ${y}`;
      const [px, py] = points[index - 1]!;
      const before = Math.min(radius, (Math.abs(x - px) + Math.abs(y - py)) / 2);
      const after = Math.min(radius, (Math.abs(next[0] - x) + Math.abs(next[1] - y)) / 2);
      const size = Math.min(before, after);
      const start = [x - Math.sign(x - px) * size, y - Math.sign(y - py) * size];
      const end = [x + Math.sign(next[0] - x) * size, y + Math.sign(next[1] - y) * size];
      return `L${start[0]} ${start[1]}Q${x} ${y} ${end[0]} ${end[1]}`;
    })
    .join('');
}

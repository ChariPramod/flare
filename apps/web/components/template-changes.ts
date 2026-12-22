import type { Block, SavedDesign } from './email-builder/design';

const sorted = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([one], [other]) => (one < other ? -1 : 1)))
    : value;
const stable = (value: unknown) => JSON.stringify(value, sorted);

export function countFieldChanges<T extends object>(saved: T, current: T) {
  return (Object.keys(current) as (keyof T)[]).filter(
    (name) => stable(saved[name]) !== stable(current[name]),
  ).length;
}

function flat(blocks: Block[]): Block[] {
  return blocks.flatMap((block): Block[] =>
    block.type === 'columns' ? [block, ...block.columns[0], ...block.columns[1]] : [block],
  );
}
const face = (block: Block) =>
  stable(
    block.type === 'columns'
      ? { ...block, columns: block.columns.map((side) => side.map(({ id }) => id)) }
      : block,
  );

export function countDesignChanges(saved: SavedDesign, current: SavedDesign) {
  const before = flat(saved.blocks as Block[]);
  const after = flat(current.blocks as Block[]);
  const old = new Map(before.map((block) => [block.id, face(block)]));
  const kept = new Set(after.map(({ id }) => id));
  const order = (blocks: Block[], known: { has: (id: string) => boolean }) =>
    blocks.flatMap(({ id }) => (known.has(id) ? [id] : [])).join();
  const { blocks: _before, ...rest } = saved;
  const { blocks: _after, ...now } = current;
  return (
    after.filter((block) => old.get(block.id) !== face(block)).length +
    before.filter(({ id }) => !kept.has(id)).length +
    Number(order(before, kept) !== order(after, old)) +
    countFieldChanges(rest, now)
  );
}

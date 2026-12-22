import { z } from 'zod';

export const fonts = {
  arial: { name: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  verdana: { name: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  tahoma: { name: 'Tahoma', stack: 'Tahoma, Verdana, sans-serif' },
  trebuchet: { name: 'Trebuchet MS', stack: "'Trebuchet MS', Tahoma, sans-serif" },
  georgia: { name: 'Georgia', stack: "Georgia, 'Times New Roman', serif" },
  times: { name: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
} as const;

export const limits = { line: 2000, run: 20000, preheader: 300 };

const id = z.string().min(1).max(64);
const line = z.string().max(limits.line);
const address = z.string().max(limits.line);
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const align = z.enum(['left', 'center', 'right']);
const span = z.object({
  text: z.string().max(limits.run),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  link: address.optional(),
});
const spans = z.array(span).max(2000);
const richNode = z.discriminatedUnion('type', [
  z.object({ type: z.literal('p'), spans }),
  z.object({ type: z.literal('ul'), items: z.array(spans).max(500) }),
  z.object({ type: z.literal('ol'), items: z.array(spans).max(500) }),
]);

const heading = z.object({
  id,
  type: z.literal('heading'),
  text: line,
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  align,
});
const text = z.object({
  id,
  type: z.literal('text'),
  content: z.array(richNode).max(500),
  align,
});
const image = z.object({
  id,
  type: z.literal('image'),
  src: address,
  alt: line,
  link: address,
  width: z.number().int().min(10).max(100),
  align,
});
const button = z.object({
  id,
  type: z.literal('button'),
  label: line,
  link: address,
  align,
  full: z.boolean(),
});
const divider = z.object({ id, type: z.literal('divider') });
const spacer = z.object({
  id,
  type: z.literal('spacer'),
  height: z.number().int().min(4).max(120),
});
const leaf = z.discriminatedUnion('type', [heading, text, image, button, divider, spacer]);
const columns = z.object({
  id,
  type: z.literal('columns'),
  columns: z.tuple([z.array(leaf).max(50), z.array(leaf).max(50)]),
});
const footer = z.object({
  id,
  type: z.literal('footer'),
  company: line,
  address: line,
  unsubscribe: line,
});
const block = z.discriminatedUnion('type', [
  heading,
  text,
  image,
  button,
  divider,
  spacer,
  columns,
  footer,
]);
export const designSchema = z.object({
  version: z.literal(1),
  preheader: z.string().max(limits.preheader),
  style: z.object({
    brand: colour,
    background: colour,
    surface: colour,
    text: colour,
    font: z.enum(Object.keys(fonts) as [keyof typeof fonts, ...(keyof typeof fonts)[]]),
    width: z.number().int().min(480).max(720),
  }),
  fallbacks: z.record(z.string().max(500)),
  blocks: z.array(block).max(200),
});

export type SavedDesign = Record<string, unknown>;
export type Design = z.infer<typeof designSchema>;
export type Block = z.infer<typeof block>;
export type Leaf = z.infer<typeof leaf>;
export type BlockType = Block['type'];
export type Span = z.infer<typeof span>;
export type RichNode = z.infer<typeof richNode>;
export type Align = z.infer<typeof align>;
export type Place = { parent: null } | { parent: string; side: 0 | 1 };
export type Position = Place & { index: number };

export const blockNames: Record<BlockType, string> = {
  heading: 'Heading',
  text: 'Text',
  image: 'Image',
  button: 'Button',
  divider: 'Divider',
  spacer: 'Space',
  columns: 'Two columns',
  footer: 'Footer',
};
export const topLevelOnly = (type: BlockType) => type === 'columns' || type === 'footer';

export function parseDesign(saved: unknown): Design | null {
  const result = designSchema.safeParse(saved);
  if (!result.success) return null;
  const ids = allBlocks(result.data).map((item) => item.id);
  return new Set(ids).size === ids.length ? result.data : null;
}

export const newId = () => crypto.randomUUID().slice(0, 13);

export function createBlock(type: BlockType): Block {
  const base = { id: newId() };
  switch (type) {
    case 'heading':
      return { ...base, type, text: 'Your heading', level: 2, align: 'left' };
    case 'text':
      return {
        ...base,
        type,
        content: [{ type: 'p', spans: [{ text: 'Write your message here.' }] }],
        align: 'left',
      };
    case 'image':
      return { ...base, type, src: '', alt: '', link: '', width: 100, align: 'center' };
    case 'button':
      return { ...base, type, label: 'Learn more', link: '', align: 'left', full: false };
    case 'divider':
      return { ...base, type };
    case 'spacer':
      return { ...base, type, height: 24 };
    case 'columns':
      return {
        ...base,
        type,
        columns: [
          [createBlock('heading') as Leaf, createBlock('text') as Leaf],
          [createBlock('heading') as Leaf, createBlock('text') as Leaf],
        ].map((side) =>
          side.map((item) => (item.type === 'heading' ? { ...item, level: 3 as const } : item)),
        ) as [Leaf[], Leaf[]],
      };
    case 'footer':
      return { ...base, type, company: '', address: '', unsubscribe: 'Unsubscribe' };
  }
}

export function allBlocks(design: Design): Block[] {
  return design.blocks.flatMap((item): Block[] =>
    item.type === 'columns' ? [item, ...item.columns[0], ...item.columns[1]] : [item],
  );
}
export const findBlock = (design: Design, blockId: string | null) =>
  allBlocks(design).find((item) => item.id === blockId);

export function locate(design: Design, blockId: string): Position | null {
  for (const [index, item] of design.blocks.entries()) {
    if (item.id === blockId) return { parent: null, index };
    if (item.type !== 'columns') continue;
    for (const side of [0, 1] as const) {
      const at = item.columns[side].findIndex((child) => child.id === blockId);
      if (at >= 0) return { parent: item.id, side, index: at };
    }
  }
  return null;
}

export function blocksAt(design: Design, place: Place): Block[] {
  if (place.parent === null) return design.blocks;
  const parent = design.blocks.find((item) => item.id === place.parent);
  return parent?.type === 'columns' ? parent.columns[place.side] : [];
}

function withBlocks(
  design: Design,
  place: Place,
  change: (blocks: readonly Block[]) => Block[],
): Design {
  if (place.parent === null) return { ...design, blocks: change(design.blocks) };
  return {
    ...design,
    blocks: design.blocks.map((item): Block => {
      if (item.id !== place.parent || item.type !== 'columns') return item;
      const columns = [...item.columns] as [Leaf[], Leaf[]];
      columns[place.side] = change(columns[place.side]) as Leaf[];
      return { ...item, columns };
    }),
  };
}

export function canPlace(design: Design, item: Block, place: Place) {
  if (place.parent !== null && topLevelOnly(item.type)) return false;
  return (
    item.type !== 'footer' ||
    !design.blocks.some((other) => other.type === 'footer' && other.id !== item.id)
  );
}

export function insertBlock(design: Design, item: Block, position: Position): Design {
  if (!canPlace(design, item, position)) return design;
  return withBlocks(design, position, (blocks) => [
    ...blocks.slice(0, position.index),
    item,
    ...blocks.slice(position.index),
  ]);
}

export function endPosition(design: Design): Position {
  const last = design.blocks.at(-1);
  return { parent: null, index: design.blocks.length - (last?.type === 'footer' ? 1 : 0) };
}

export function afterBlock(design: Design, type: BlockType, selected: string | null): Position {
  const at = selected ? locate(design, selected) : null;
  if (!at || type === 'footer')
    return type === 'footer' ? { parent: null, index: design.blocks.length } : endPosition(design);
  if (at.parent !== null && topLevelOnly(type))
    return { parent: null, index: locate(design, at.parent)!.index + 1 };
  if (at.parent === null && design.blocks[at.index]?.type === 'footer') return at;
  return { ...at, index: at.index + 1 };
}

export function updateBlock(design: Design, blockId: string, change: Partial<Block>): Design {
  const at = locate(design, blockId);
  if (!at) return design;
  return withBlocks(design, at, (blocks) =>
    blocks.map((item) => (item.id === blockId ? ({ ...item, ...change } as Block) : item)),
  );
}

export function removeBlock(design: Design, blockId: string): Design {
  const at = locate(design, blockId);
  if (!at) return design;
  return withBlocks(design, at, (blocks) => blocks.filter((item) => item.id !== blockId));
}

export function duplicateBlock(design: Design, blockId: string) {
  const at = locate(design, blockId);
  const item = findBlock(design, blockId);
  if (!at || !item || item.type === 'footer') return null;
  const copy = structuredClone(item);
  copy.id = newId();
  if (copy.type === 'columns')
    for (const side of copy.columns) for (const child of side) child.id = newId();
  return { design: insertBlock(design, copy, { ...at, index: at.index + 1 }), id: copy.id };
}

export function moveBlock(design: Design, blockId: string, to: Position): Design {
  const from = locate(design, blockId);
  const item = findBlock(design, blockId);
  if (!from || !item || to.parent === blockId || !canPlace(design, item, to)) return design;
  const samePlace =
    from.parent === to.parent &&
    (from.parent === null || to.parent === null || from.side === to.side);
  const index = samePlace && from.index < to.index ? to.index - 1 : to.index;
  if (samePlace && index === from.index) return design;
  return insertBlock(removeBlock(design, blockId), item, { ...to, index });
}

export function nudgeBlock(design: Design, blockId: string, step: -1 | 1): Design {
  const at = locate(design, blockId);
  if (!at) return design;
  const next = at.index + step;
  if (next >= 0 && next < blocksAt(design, at).length)
    return moveBlock(design, blockId, { ...at, index: step > 0 ? next + 1 : next });
  if (at.parent === null) return design;
  const parent = locate(design, at.parent)!.index;
  return moveBlock(design, blockId, { parent: null, index: parent + (step > 0 ? 1 : 0) });
}

export function switchColumn(design: Design, blockId: string, side: 0 | 1): Design {
  const at = locate(design, blockId);
  if (!at || at.parent === null || at.side === side) return design;
  const place = { parent: at.parent, side };
  return moveBlock(design, blockId, {
    ...place,
    index: Math.min(at.index, blocksAt(design, place).length),
  });
}

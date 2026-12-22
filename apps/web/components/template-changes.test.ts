import { describe, expect, it } from 'vitest';
import { duplicateBlock, moveBlock, removeBlock, updateBlock } from './email-builder/design';
import { starters } from './email-builder/starters';
import { countDesignChanges, countFieldChanges } from './template-changes';

const design = starters[0]!.create();
const [first, second] = design.blocks;

describe('countDesignChanges', () => {
  it('ignores the order of the keys', () => {
    const turned = {
      ...design,
      blocks: design.blocks.map((block) => Object.fromEntries(Object.entries(block).toReversed())),
    };
    expect(countDesignChanges(turned, design)).toBe(0);
  });
  it('counts an edited, an added and a removed block once each', () => {
    const edited = updateBlock(design, first!.id, { align: 'right' });
    expect(countDesignChanges(design, edited)).toBe(1);
    const copied = duplicateBlock(edited, second!.id)!.design;
    expect(countDesignChanges(design, copied)).toBe(2);
    expect(countDesignChanges(design, removeBlock(copied, second!.id))).toBe(3);
  });
  it('counts a move as one change', () => {
    const moved = moveBlock(design, first!.id, { parent: null, index: 2 });
    expect(countDesignChanges(design, moved)).toBe(1);
  });
  it('counts the preview line and the colours apart', () => {
    const changed = {
      ...design,
      preheader: 'New',
      style: { ...design.style, brand: '#000000' },
    };
    expect(countDesignChanges(design, changed)).toBe(2);
  });
});

it('counts the fields that differ', () => {
  expect(countFieldChanges({ html: 'a', text: 'b' }, { html: 'a', text: 'c' })).toBe(1);
});

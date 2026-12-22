import { describe, expect, it } from 'vitest';
import { cardWidth, layoutOf, wirePath } from './layout';
import type { Definition, SequenceStep } from './sequence';

const wait = (id: string, next: string | null): SequenceStep => ({
  id,
  name: id,
  type: 'wait',
  seconds: 60,
  next,
});
const definition: Definition = {
  trigger: 'signed_up',
  entry: 'f',
  steps: [
    { id: 'f', name: 'f', type: 'condition', condition: {}, then: 'yes', else: 'end' },
    wait('yes', 'end'),
    wait('end', null),
  ],
};

describe('the place of each step', () => {
  const { boxes, wires, width } = layoutOf(definition, () => 80);

  it('puts a joined step below everything that leads to it', () => {
    expect(boxes.get('end')!.y).toBeGreaterThan(boxes.get('yes')!.y + 80);
  });

  it('keeps cards apart and inside the drawing', () => {
    const cards = [...boxes.values()];
    for (const [index, one] of cards.entries()) {
      expect(one.x).toBeGreaterThanOrEqual(0);
      expect(one.x + cardWidth).toBeLessThanOrEqual(width);
      for (const other of cards.slice(index + 1))
        expect(
          one.y + one.height <= other.y ||
            other.y + other.height <= one.y ||
            one.x + cardWidth <= other.x ||
            other.x + cardWidth <= one.x,
        ).toBe(true);
    }
  });

  it('gives every path one line, with an end where nothing follows', () => {
    expect(wires.map(({ place, ends }) => [place.from, place.branch, ends])).toEqual([
      [null, 'next', false],
      ['f', 'then', false],
      ['yes', 'next', false],
      ['end', 'next', true],
      ['f', 'else', false],
    ]);
    expect(wires.at(-1)!.points.at(-1)).toEqual([
      boxes.get('end')!.x + cardWidth / 2,
      boxes.get('end')!.y,
    ]);
  });

  it('rounds corners and keeps straight lines straight', () => {
    expect(
      wirePath([
        [0, 0],
        [0, 40],
      ]),
    ).toBe('M0 0L0 40');
    expect(
      wirePath([
        [0, 0],
        [0, 40],
        [40, 40],
      ]),
    ).toBe('M0 0L0 30Q0 40 10 40L40 40');
  });
});

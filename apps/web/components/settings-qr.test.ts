import { expect, it } from 'vitest';
import { qrGrid, qrPath } from './settings-qr';

const draw = (grid: boolean[][]) =>
  grid.map((row) => row.map((dark) => (dark ? '#' : '.')).join('')).join('\n');

it('keeps the drawing that a phone reader accepted', () => {
  expect(draw(qrGrid('a')!)).toMatchInlineSnapshot(`
    "#######.....#.#######
    #.....#.###.#.#.....#
    #.###.#...##..#.###.#
    #.###.#..#..#.#.###.#
    #.###.#.#.#.#.#.###.#
    #.....#..##.#.#.....#
    #######.#.#.#.#######
    ...........##........
    #.#.#.#..#.#....#..#.
    .##..#.####...#...##.
    ...#.##.#...#...#...#
    #.......##....#...#..
    #....##.#...#.#.#.#.#
    ........#..#.#.#.#.##
    #######....#.###.####
    #.....#..#.###.###...
    #.###.#.#..#.###.##.#
    #.###.#.......#...##.
    #.###.#.#...#...#...#
    #.....#..##...#...##.
    #######.##..#.#.#.###"
  `);
});

it('grows with the text and gives up when the text does not fit', () => {
  const uri = `otpauth://totp/Flare:owner%40example.com?secret=${'A'.repeat(32)}&issuer=Flare`;
  expect(qrGrid(uri)!.length).toBeGreaterThan(qrGrid('a')!.length);
  expect(qrGrid('é'.repeat(400))).toBeNull();
});

it('draws one square per dark module', () => {
  expect(
    qrPath([
      [true, false],
      [false, true],
    ]),
  ).toBe('M0 0h1v1h-1zM1 1h1v1h-1z');
});

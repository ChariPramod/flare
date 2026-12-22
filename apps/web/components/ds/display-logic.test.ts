import { describe, expect, it } from 'vitest';
import { initialsOf, toneOf } from './avatar';
import { insideSpark, sparkDots } from './spark-dots';

describe('avatar', () => {
  it('takes the first and the last initial', () => {
    expect(initialsOf('Maya Okafor')).toBe('MO');
    expect(initialsOf('  ines  maria duarte ')).toBe('ID');
    expect(initialsOf('Northwind')).toBe('N');
    expect(initialsOf('')).toBe('');
  });
  it('gives a name the same colour every time, whatever its case', () => {
    expect(toneOf('Maya Okafor')).toBe(toneOf(' maya okafor '));
  });
});

describe('spark', () => {
  it('holds the centre and the tips but not the corners', () => {
    expect(insideSpark(0, 0)).toBe(true);
    expect(insideSpark(0, 13)).toBe(true);
    expect(insideSpark(-13, 0)).toBe(true);
    expect(insideSpark(8, 8)).toBe(false);
    expect(insideSpark(14, 0)).toBe(false);
  });
  it('is the same on all four sides', () => {
    const dots = sparkDots(48, 8);
    const keys = new Set(dots.map(({ x, y }) => `${x} ${y}`));
    for (const { x, y } of dots) {
      expect(keys.has(`${0 - x} ${y}`)).toBe(true);
      expect(keys.has(`${y} ${x}`)).toBe(true);
    }
    expect(dots.filter(({ y }) => y === 0)).toHaveLength(13);
  });
});

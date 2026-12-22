import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  carriedBox,
  changeGlyphs,
  countAt,
  durations,
  formatNumber,
  magneticPull,
  slowSpring,
  springAt,
  springLengths,
  springTiming,
  springs,
  type Glyph,
} from './motion';

describe('numbers', () => {
  it('formats with grouping and fixed decimals', () => {
    expect(formatNumber(8240)).toBe('8,240');
    expect(formatNumber(45.2, 1)).toBe('45.2');
    expect(formatNumber(12, 1)).toBe('12.0');
  });
  it('counts from zero, only upwards, and ends on the exact value', () => {
    expect(countAt(8240, 0)).toBe('0');
    const seen = Array.from({ length: 21 }, (_, step) =>
      Number(countAt(8240, step / 20).replaceAll(',', '')),
    );
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(countAt(45.2, 1, 1)).toBe('45.2');
    expect(countAt(45.2, 1.4, 1)).toBe('45.2');
  });
  it('keeps the sign of a negative number and never shows minus zero', () => {
    expect(countAt(-12, 0)).toBe('0');
    expect(countAt(-12, 0.5)).toMatch(/^-\d+$/);
    expect(countAt(-12, 1)).toBe('-12');
  });
});

describe('changing digits', () => {
  const shown = (glyphs: Glyph[], state?: Glyph['state']) =>
    glyphs
      .filter((glyph) => glyph.state === state)
      .sort((a, b) => b.place - a.place)
      .map(({ char }) => char)
      .join('');
  it('moves only the digits that changed', () => {
    const next = changeGlyphs(changeGlyphs([], '1,204', 0), '1,214', 1);
    expect(shown(next)).toBe('1,24');
    expect(shown(next, 'arriving')).toBe('1');
    expect(shown(next, 'leaving')).toBe('0');
  });
  it('lines digits up from the right and never moves a separator', () => {
    const next = changeGlyphs(changeGlyphs([], '999', 0), '1,000', 1);
    expect(shown(next)).toBe(',');
    expect(shown(next, 'arriving')).toBe('1000');
    expect(shown(next, 'leaving')).toBe('999');
  });
  it('turns an arriving digit into a leaving one when the next change interrupts it', () => {
    const first = changeGlyphs(changeGlyphs([], '412', 0), '413', 1);
    const second = changeGlyphs(first, '414', 2);
    const arrived = first.find(({ state }) => state === 'arriving')!;
    expect(second.filter(({ state }) => state === 'leaving')).toEqual([
      { ...arrived, state: 'leaving' },
    ]);
  });
});

describe('magnetic pull', () => {
  it('lets go 16px outside the button', () => {
    expect(magneticPull(66, 0, 100, 40)).toBeNull();
    expect(magneticPull(0, -36, 100, 40)).toBeNull();
    expect(magneticPull(65.9, 0, 100, 40)).not.toBeNull();
  });
  it('is a fifth of the distance, fading from the edge to the end of the zone', () => {
    expect(magneticPull(20, 10, 100, 40)).toEqual({ x: 4, y: 2 });
    expect(magneticPull(10, 28, 100, 40)).toEqual({ x: 1, y: expect.closeTo(2.8) });
    expect(magneticPull(0, 0, 100, 40)).toEqual({ x: 0, y: 0 });
  });
  it('never pulls further than 6px sideways and 4px up or down', () => {
    expect(magneticPull(-100, -40, 200, 80)).toEqual({ x: -6, y: -4 });
  });
  it('lets go when a press is dragged off the button', () => {
    expect(magneticPull(50, 0, 100, 40, true)).toEqual({ x: 6, y: 0 });
    expect(magneticPull(51, 0, 100, 40, true)).toBeNull();
  });
});

describe('sliding highlight', () => {
  it('follows the old item when it moved, and keeps its own size', () => {
    class Rect {
      constructor(
        private x: number,
        private y: number,
      ) {}
      get left() {
        return this.x;
      }
      get top() {
        return this.y;
      }
      get width() {
        return 80;
      }
      get height() {
        return 30;
      }
    }
    expect(carriedBox(new Rect(12, 50), new Rect(10, 50), new Rect(10, 20))).toEqual({
      left: 12,
      top: 20,
      width: 80,
      height: 30,
    });
  });
});

describe('timing', () => {
  it('has the same durations as globals.css', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
    for (const [step, milliseconds] of Object.entries(durations)) {
      expect(css).toContain(`--duration-${step}: calc(${milliseconds}ms * var(--motion-scale));`);
    }
  });
  it('writes the CSS springs from the same springs', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
    for (const name of ['slide', 'snap', 'pull'] as const) {
      const milliseconds = springLengths[name];
      const curve = css.match(new RegExp(`--spring-${name}: linear\\(([^)]+)\\)`))![1]!;
      const points = curve.split(',').map(Number);
      expect(css).toContain(`--duration-${name}: calc(${milliseconds}ms * var(--motion-scale));`);
      for (const [index, point] of points.entries()) {
        const time = (index / (points.length - 1)) * milliseconds;
        expect(Math.abs(springAt(name, time) - point)).toBeLessThan(0.01);
      }
    }
  });
  it('slows every spring down five times without changing its shape', () => {
    expect(slowSpring(springs.soft, 5)).toEqual({ type: 'spring', duration: 2.5, bounce: 0.2 });
    expect(slowSpring(springs.slide, 5)).toEqual({
      type: 'spring',
      stiffness: 28,
      damping: 10,
      mass: 0.8,
    });
  });
  it('settles on the target', () => {
    for (const name of ['snap', 'slide', 'soft', 'pull'] as const) {
      expect(springAt(name, 2000)).toBeCloseTo(1, 2);
      expect(Math.abs(springAt(name, springLengths[name]) - 1)).toBeLessThan(0.01);
    }
    expect(springTiming('slide').duration).toBe(300);
    expect(springTiming('slide', 5).duration).toBe(1500);
    expect(springTiming('slide', 5).easing).toBe(springTiming('slide').easing);
  });
});

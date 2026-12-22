import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  carriedBox,
  countAt,
  durations,
  formatNumber,
  magneticPull,
  slowSpring,
  springAt,
  springTiming,
  springs,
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

describe('magnetic pull', () => {
  it('lets go outside 1.5 times the size', () => {
    expect(magneticPull(76, 0, 100, 40)).toBeNull();
    expect(magneticPull(0, 31, 100, 40)).toBeNull();
    expect(magneticPull(75, 0, 100, 40)).toEqual({ x: 6, y: 0 });
  });
  it('never pulls further than 6px in any direction', () => {
    for (let x = -75; x <= 75; x += 5) {
      for (let y = -30; y <= 30; y += 5) {
        const pull = magneticPull(x, y, 100, 40)!;
        expect(Math.hypot(pull.x, pull.y)).toBeLessThanOrEqual(6.000001);
      }
    }
  });
  it('rests at the centre', () => {
    expect(magneticPull(0, 0, 100, 40)).toEqual({ x: 0, y: 0 });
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
  it('slows every spring down five times without changing its shape', () => {
    expect(slowSpring(springs.slide, 5)).toEqual({ type: 'spring', duration: 2, bounce: 0.15 });
    expect(slowSpring(springs.pull, 5)).toEqual({
      type: 'spring',
      stiffness: 6,
      damping: 3,
      mass: 0.1,
    });
  });
  it('settles on the target', () => {
    for (const name of ['snap', 'slide', 'soft', 'pull'] as const) {
      expect(springAt(name, 2000)).toBeCloseTo(1, 2);
    }
    expect(springTiming('slide', 5).duration).toBeGreaterThan(springTiming('slide').duration * 4.5);
  });
});

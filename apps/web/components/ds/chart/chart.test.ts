import { describe, expect, it } from 'vitest';
import { nextPlace } from './explore';
import {
  changeFrom,
  counts,
  formatAxis,
  formatDay,
  formatFull,
  formatRate,
  formatTooltip,
  rates,
} from './format';
import {
  bands,
  closePath,
  curvePath,
  funnelPath,
  heatCell,
  heatLevel,
  heatSteps,
  labelStep,
  niceTicks,
  pieceAt,
  resample,
  spread,
  stackHeights,
  tooltipPlace,
} from './scale';

describe('format', () => {
  it('is short on the axis and longer in the tooltip', () => {
    expect([0, 500, 2500, 20_000, 1_200_000].map(formatAxis)).toEqual([
      '0',
      '500',
      '2.5K',
      '20K',
      '1.2M',
    ]);
    expect([8240, 24_120].map(formatTooltip)).toEqual(['8,240', '24.1K']);
    expect(counts.full(24_120)).toBe('24,120');
  });
  it('uses a real minus sign and never minus zero', () => {
    expect(formatFull(-1204)).toBe('−1,204');
    expect(formatRate(-0.04)).toBe('0.0%');
    expect(formatRate(-3.25)).toMatch(/^−3\.[23]%$/);
  });
  it('writes dates and rates', () => {
    expect(formatDay('2026-11-10')).toBe('Nov 10, 2026');
    expect(formatRate(100)).toBe('100%');
    expect(rates.axis(40)).toBe('40%');
    expect(rates.tooltip(45)).toBe('45.0%');
  });
  it('has no change without a day before', () => {
    expect(changeFrom(120, 100)).toBeCloseTo(20);
    expect(changeFrom(120, undefined)).toBeNull();
    expect(changeFrom(120, 0)).toBeNull();
  });
});

describe('scales', () => {
  it('picks round ticks that cover the data', () => {
    expect(niceTicks(1936, 4)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(niceTicks(47.1, 4)).toEqual([0, 20, 40, 60]);
    expect(niceTicks(3, 4, true)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(0, 4, true)).toEqual([0, 1]);
    expect(niceTicks(0.3, 3)).toEqual([0, 0.1, 0.2, 0.3]);
  });
  it('gives every bar the same whole width', () => {
    expect(bands(905, 30)).toEqual({ band: 30, start: 2 });
    expect(bands(100, 50)).toEqual({ band: 2, start: 0 });
  });
  it('thins labels to what fits', () => {
    expect(labelStep(30, 43)).toBe(2);
    expect(labelStep(9, 43)).toBe(7);
    expect(labelStep(200, 43)).toBe(1);
  });
  it('keeps small pieces visible without changing the total', () => {
    const heights = stackHeights([1000, 1, 0], 0.1);
    expect(heights[1]).toBe(2);
    expect(heights[2]).toBe(0);
    expect(heights[0]! + heights[1]! + 1.5).toBeCloseTo(100.1);
    expect(stackHeights([0, 0], 1)).toEqual([0, 0]);
    expect(stackHeights([0, 7], 10)).toEqual([0, 70]);
  });
  it('resamples to another number of points', () => {
    expect(resample([0, 10], 3)).toEqual([0, 5, 10]);
    expect(resample([4, 8], 2)).toEqual([4, 8]);
    expect(resample([], 2)).toEqual([0, 0]);
    expect(spread(1, 100)).toEqual([50]);
  });
  it('steps heat from empty to full', () => {
    const steps = heatSteps([0, 0, 2, 4, 6, 8, 155]);
    expect([0, 2, 4, 6, 8, 155].map((value) => heatLevel(value, steps))).toEqual([
      0, 1, 1, 2, 3, 4,
    ]);
    expect(heatLevel(232, heatSteps([0, 232]))).toBe(4);
    expect(heatLevel(0, heatSteps([]))).toBe(0);
  });

  it('shrinks the squares before it drops a column', () => {
    expect(heatCell(500, 24, 12, 3)).toEqual({ cell: 12, gap: 3 });
    expect(heatCell(248, 24, 12, 3)).toEqual({ cell: 8, gap: 2 });
    expect(heatCell(248, 40, 12, 3)).toEqual({ cell: 12, gap: 3 });
    expect(heatCell(190, 24, 6, 2)).toEqual({ cell: 6, gap: 2 });
    expect(heatCell(256, 24, 6, 2, true)).toEqual({ cell: 8, gap: 2.75 });
  });
});

describe('paths', () => {
  it('passes through every point and never overshoots', () => {
    const dots = [
      { x: 0, y: 10 },
      { x: 30, y: 40 },
      { x: 60, y: 40 },
      { x: 90, y: 5 },
    ];
    const path = curvePath(dots);
    expect(path.match(/C/g)).toHaveLength(3);
    const ys = [...path.matchAll(/,(-?[\d.]+)/g)].map(([, y]) => Number(y));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(5);
    expect(closePath(path, dots, 50).endsWith('L90,50L0,50Z')).toBe(true);
    expect(curvePath([{ x: 5, y: 5 }])).toBe('M5,5');
  });
  it('draws a closed, mirrored band', () => {
    const path = funnelPath([100, 50], 100, 60);
    expect(path.startsWith('M0,10')).toBe(true);
    expect(path).toContain('L100,35');
    expect(path).toContain('L100,85');
    expect(path.endsWith('L0,110Z')).toBe(true);
  });
});

describe('tooltip', () => {
  it('sits right of the point and flips near the edge', () => {
    expect(tooltipPlace(100, 150, 0, 600, 'right')).toEqual({ left: 112, side: 'right' });
    expect(tooltipPlace(500, 150, 0, 600, 'right')).toEqual({ left: 338, side: 'left' });
  });
  it('does not flip back until there is clear room', () => {
    expect(tooltipPlace(430, 150, 0, 600, 'left').side).toBe('left');
    expect(tooltipPlace(400, 150, 0, 600, 'left').side).toBe('right');
  });
  it('stays inside a narrow plot', () => {
    expect(tooltipPlace(140, 170, 0, 280, 'right').left).toBe(0);
  });
});

describe('keyboard', () => {
  const grid = { columns: 30, rows: 2 };
  const at = (column: number, row: number | null) => ({ column, row });
  it('moves by point and stops at the ends', () => {
    expect(nextPlace('ArrowLeft', at(29, null), grid)).toEqual(at(28, null));
    expect(nextPlace('ArrowRight', at(29, null), grid)).toEqual(at(29, null));
    expect(nextPlace('Home', at(12, 1), grid)).toEqual(at(0, 1));
    expect(nextPlace('End', at(12, 1), grid)).toEqual(at(29, 1));
  });
  it('picks one series, then all of them again', () => {
    expect(nextPlace('ArrowDown', at(3, null), grid)).toEqual(at(3, 0));
    expect(nextPlace('ArrowDown', at(3, 1), grid)).toEqual(at(3, 1));
    expect(nextPlace('ArrowUp', at(3, 0), grid)).toEqual(at(3, null));
    expect(nextPlace('ArrowDown', at(3, null), { columns: 30, rows: 1 })).toBeNull();
  });
  it('moves by row in a grid', () => {
    const cells = { columns: 24, rows: 7, cells: true };
    expect(nextPlace('ArrowUp', at(3, 0), cells)).toEqual(at(3, 0));
    expect(nextPlace('ArrowDown', at(3, 0), cells)).toEqual(at(3, 1));
    expect(nextPlace('Tab', at(3, 0), cells)).toBeNull();
  });
});

describe('pieceAt', () => {
  const stack = [{ values: [6, 0] }, { values: [2, 3] }];
  it('finds the piece of a stacked bar under the pointer', () => {
    expect(pieceAt(stack, 0, 1)).toBe(0);
    expect(pieceAt(stack, 0, 7)).toBe(1);
    expect(pieceAt(stack, 1, 1)).toBe(1);
  });
  it('finds nothing above the bar', () => {
    expect(pieceAt(stack, 0, 9)).toBeNull();
  });
});

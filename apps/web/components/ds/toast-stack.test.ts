import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { easePanel, easeSoft, stackHeight, stackPlaces } from './toast-stack';

describe('toast stack', () => {
  it('tucks the older ones behind at 0.95 and 0.9, and hides the fourth', () => {
    const places = stackPlaces([60, 60, 60, 60], false);
    expect(places.map(({ scale }) => scale)).toEqual([1, 0.95, 0.9, 0.9]);
    expect(places.map(({ y }) => y)).toEqual([0, -10, -20, -20]);
    expect(places.map(({ opacity }) => opacity)).toEqual([1, 1, 1, 0]);
    expect(stackHeight([60, 60, 60, 60], false)).toBe(80);
  });
  it('lines up the tops when heights differ and cuts what is taller than the front', () => {
    const [, taller, shorter] = stackPlaces([60, 80, 40], false);
    expect(taller).toMatchObject({ y: 10, clipPath: 'inset(-1px -1px 20px -1px)' });
    expect(shorter).toMatchObject({ y: -40, clipPath: 'inset(-1px -1px 0px -1px)' });
  });
  it('spreads out at full size', () => {
    const places = stackPlaces([60, 80, 40, 60], true);
    expect(places.map(({ y }) => y)).toEqual([0, -68, -156, -156]);
    expect(places.every(({ scale }) => scale === 1)).toBe(true);
    expect(stackHeight([60, 80, 40, 60], true)).toBe(196);
  });
  it('uses the curves of globals.css', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
    expect(css).toContain(`--ease-panel: cubic-bezier(${easePanel.join(', ')});`);
    expect(css).toContain(`--ease-soft: cubic-bezier(${easeSoft.join(', ')});`);
  });
});

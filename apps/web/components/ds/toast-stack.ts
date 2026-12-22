export const visibleToasts = 3;
export const peek = 10;
export const gap = 8;
export const rise = 64;
export const easePanel = [0.2, 0.4, 0.2, 1] as const;
export const easeSoft = [0, 0, 0.2, 1] as const;

export type Place = { y: number; scale: number; opacity: number; clipPath: string };

const open = 'inset(-60px -60px -60px -60px)';

export function stackPlaces(heights: number[], expanded: boolean): Place[] {
  const front = heights[0] ?? 0;
  let below = 0;
  return heights.map((height, index) => {
    const step = Math.min(index, visibleToasts - 1);
    const opacity = index < visibleToasts ? 1 : 0;
    if (expanded || index === 0) {
      const y = below === 0 ? 0 : -below;
      if (index < visibleToasts - 1) below += height + gap;
      return { y, scale: 1, opacity, clipPath: open };
    }
    return {
      y: height - front - step * peek,
      scale: Number((1 - step * 0.05).toFixed(2)),
      opacity,
      clipPath: `inset(-1px -1px ${Math.max(0, height - front)}px -1px)`,
    };
  });
}

export function stackHeight(heights: number[], expanded: boolean) {
  const shown = heights.slice(0, visibleToasts);
  if (!shown.length) return 0;
  return expanded
    ? shown.reduce((total, height) => total + height, 0) + gap * (shown.length - 1)
    : shown[0]! + peek * (shown.length - 1);
}

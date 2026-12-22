export const flick = { speed: 300, share: 0.4 } as const;

export function shouldDismiss(offset: number, velocity: number, size: number) {
  if (offset <= 0 || velocity < -flick.speed / 3) return false;
  return velocity > flick.speed || offset > size * flick.share;
}

export function dragShade(offset: number, size: number) {
  return size > 0 ? 1 - Math.min(1, Math.max(0, offset / size)) : 1;
}

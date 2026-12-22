const arm = 13;

function along(t: number, points: [number, number, number, number]) {
  const [from, one, two, to] = points;
  return (
    (1 - t) ** 3 * from + 3 * (1 - t) ** 2 * t * one + 3 * (1 - t) * t ** 2 * two + t ** 3 * to
  );
}
const quarter = Array.from({ length: 65 }, (_, step) => ({
  x: along(step / 64, [0, 1, 4.5, arm]),
  y: along(step / 64, [arm, 4.5, 1, 0]),
}));

export function insideSpark(x: number, y: number) {
  const right = Math.abs(x);
  const next = quarter.findIndex((point) => point.x >= right);
  if (next < 0) return false;
  const to = quarter[next]!;
  const from = quarter[Math.max(next - 1, 0)]!;
  const share = next ? (right - from.x) / (to.x - from.x) : 0;
  return Math.abs(y) <= from.y + (to.y - from.y) * share;
}

export function sparkDots(reach: number, pitch: number) {
  const steps = Math.floor(reach / pitch);
  const line = Array.from({ length: steps * 2 + 1 }, (_, index) => (index - steps) * pitch);
  return line
    .flatMap((y) => line.map((x) => ({ x, y })))
    .filter(({ x, y }) => insideSpark((x / reach) * arm, (y / reach) * arm));
}

export const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

const niceSteps = [1, 2, 2.5, 5, 10];
export function niceTicks(max: number, intervals: number, whole = false): number[] {
  const top = max > 0 ? max : 1;
  const rough = top / Math.max(1, intervals);
  const power = 10 ** Math.floor(Math.log10(rough));
  const nice = niceSteps.map((size) => size * power).find((size) => size >= rough * 0.999)!;
  const step = whole ? Math.ceil(nice) : nice;
  const count = Math.max(1, Math.ceil(top / step - 1e-9));
  return Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

export function bands(width: number, count: number) {
  const exact = count ? width / count : 0;
  const band = exact < 4 ? exact : Math.floor(exact);
  return { band, start: exact < 4 ? 0 : Math.floor((width - band * count) / 2) };
}

const labelSteps = [1, 2, 3, 4, 5, 6, 7, 10, 12, 14, 15, 20, 30, 60, 90];
export function labelStep(spacing: number, labelWidth: number, gap = 14) {
  const needed = (labelWidth + gap) / Math.max(spacing, 0.01);
  return labelSteps.find((step) => step >= needed) ?? Math.ceil(needed);
}

export function stackHeights(values: number[], perUnit: number, least = 2, gap = 1.5): number[] {
  const seen = values.filter((value) => value > 0).length;
  if (!seen) return values.map(() => 0);
  const total = Math.max(
    values.reduce((sum, value) => sum + Math.max(value, 0), 0) * perUnit,
    seen * least + (seen - 1) * gap,
  );
  const largest = values.indexOf(Math.max(...values));
  const heights = values.map((value) => (value > 0 ? Math.max(value * perUnit, least) : 0));
  const others = heights.reduce(
    (sum, height, index) => (index === largest ? sum : sum + height),
    0,
  );
  heights[largest] = Math.max(least, total - others - (seen - 1) * gap);
  return heights;
}

export type Dot = { x: number; y: number };
const at = (value: number) => Number(value.toFixed(3));

export function curvePath(dots: Dot[]): string {
  const [first] = dots;
  if (!first) return '';
  const last = dots.length - 1;
  const slopes = dots
    .slice(1)
    .map((dot, index) => (dot.y - dots[index]!.y) / (dot.x - dots[index]!.x || 1));
  const tangents = dots.map((_, index) => {
    if (index === 0) return slopes[0] ?? 0;
    if (index === last) return slopes[last - 1]!;
    const [before, after] = [slopes[index - 1]!, slopes[index]!];
    if (before * after <= 0) return 0;
    return (2 * before * after) / (before + after);
  });
  let path = `M${at(first.x)},${at(first.y)}`;
  for (let index = 0; index < last; index++) {
    const [from, to] = [dots[index]!, dots[index + 1]!];
    const third = (to.x - from.x) / 3;
    path += `C${at(from.x + third)},${at(from.y + tangents[index]! * third)},${at(to.x - third)},${at(to.y - tangents[index + 1]! * third)},${at(to.x)},${at(to.y)}`;
  }
  return path;
}

export function closePath(line: string, dots: Dot[], base: number): string {
  if (!dots.length) return '';
  return `${line}L${at(dots.at(-1)!.x)},${at(base)}L${at(dots[0]!.x)},${at(base)}Z`;
}

export function spread(count: number, width: number): number[] {
  return Array.from({ length: count }, (_, index) =>
    count === 1 ? width / 2 : (index / (count - 1)) * width,
  );
}

export function resample(values: number[], count: number): number[] {
  if (values.length === count) return values;
  if (!values.length) return Array.from({ length: count }, () => 0);
  return spread(count, values.length - 1).map((place) => {
    const low = Math.floor(place);
    const high = Math.min(low + 1, values.length - 1);
    return values[low]! + (values[high]! - values[low]!) * (place - low);
  });
}

export type Side = 'left' | 'right';
export function tooltipPlace(
  x: number,
  size: number,
  low: number,
  high: number,
  side: Side,
  gap = 12,
  slack = 24,
): { left: number; side: Side } {
  const room = high - (x + gap + size);
  const next: Side = room < 0 ? 'left' : room >= slack ? 'right' : side;
  const left = next === 'right' ? x + gap : x - gap - size;
  return { left: Math.round(clamp(left, low, Math.max(low, high - size))), side: next };
}

export function heatCell(width: number, columns: number, cell: number, gap: number, fill = false) {
  const pitch = (width + gap) / columns;
  const fits = Math.floor(pitch);
  if (fill && fits > cell + gap) return { cell: fits - gap, gap: pitch - fits + gap };
  if (fits >= cell + gap) return { cell, gap };
  const room = fits >= 16 ? gap : 2;
  return fits >= 8 ? { cell: fits - room, gap: room } : { cell, gap };
}

export function heatSteps(values: number[]) {
  const busy = values.filter((value) => value > 0).sort((a, b) => a - b);
  const at = (share: number) => busy[Math.floor((busy.length - 1) * share)] ?? 0;
  return [at(0.25), at(0.5), at(0.75), at(1)];
}

export function heatLevel(value: number, steps: number[]) {
  if (value <= 0) return 0;
  return value >= steps[3]! ? 4 : 1 + steps.slice(0, 3).filter((step) => value > step).length;
}

export function funnelPath(heights: number[], width: number, middle: number, extra = 0): string {
  if (!heights.length) return '';
  const step = width / heights.length;
  const half = heights.map((height) => height / 2 + extra);
  const flat = step * 0.24;
  const edge = (sign: 1 | -1, order: number[]) =>
    order
      .map((index, turn) => {
        const forward = sign === -1;
        const y = middle + sign * half[index]!;
        const centre = step * (index + 0.5);
        const enter =
          index === (forward ? 0 : heights.length - 1)
            ? forward
              ? 0
              : width
            : centre + (forward ? -flat : flat);
        const leave =
          index === (forward ? heights.length - 1 : 0)
            ? forward
              ? width
              : 0
            : centre + (forward ? flat : -flat);
        const before = order[turn - 1];
        const from = before === undefined ? 0 : step * (before + 0.5) + (forward ? flat : -flat);
        const bend = (from + enter) / 2;
        const move =
          before === undefined
            ? `${forward ? 'M' : 'L'}${at(enter)},${at(y)}`
            : `C${at(bend)},${at(middle + sign * half[before]!)},${at(bend)},${at(y)},${at(enter)},${at(y)}`;
        return `${move}L${at(leave)},${at(y)}`;
      })
      .join('');
  const order = heights.map((_, index) => index);
  return `${edge(-1, order)}${edge(1, order.toReversed())}Z`;
}

export function pieceAt(stack: { values: number[] }[], column: number, value: number) {
  let reached = 0;
  const piece = stack.findIndex(({ values }) => {
    reached += values[column] ?? 0;
    return value <= reached;
  });
  return piece < 0 || value < 0 ? null : piece;
}

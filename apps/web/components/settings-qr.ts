const checkLength = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
];
const blockCount = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];
const masks: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
const bitOf = (value: number, index: number) => ((value >>> index) & 1) === 1;

function totalBytes(version: number) {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const marks = Math.floor(version / 7) + 2;
    bits -= (25 * marks - 10) * marks - 55;
    if (version >= 7) bits -= 36;
  }
  return Math.floor(bits / 8);
}
const dataBytes = (version: number) =>
  totalBytes(version) - checkLength[version]! * blockCount[version]!;

function multiply(a: number, b: number) {
  let result = 0;
  for (let bit = 7; bit >= 0; bit--) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d);
    result ^= ((b >>> bit) & 1) * a;
  }
  return result;
}

function divisor(length: number) {
  const result: number[] = Array.from({ length }, (_, index) => (index === length - 1 ? 1 : 0));
  let root = 1;
  for (let step = 0; step < length; step++) {
    for (let index = 0; index < length; index++) {
      result[index] = multiply(result[index]!, root) ^ (result[index + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  return result;
}

function remainder(data: number[], by: number[]) {
  const result = by.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ result.shift()!;
    result.push(0);
    by.forEach((value, index) => {
      result[index]! ^= multiply(value, factor);
    });
  }
  return result;
}

function pack(bytes: Uint8Array, version: number) {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let index = length - 1; index >= 0; index--) bits.push((value >>> index) & 1);
  };
  const room = dataBytes(version) * 8;
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, room - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let filler = 0xec; bits.length < room; filler ^= 0xec ^ 0x11) put(filler, 8);
  return Array.from({ length: room / 8 }, (_, index) =>
    bits.slice(index * 8, index * 8 + 8).reduce((byte, bit) => (byte << 1) | bit, 0),
  );
}

function withChecks(data: number[], version: number) {
  const count = blockCount[version]!;
  const checks = checkLength[version]!;
  const total = totalBytes(version);
  const short = count - (total % count);
  const size = Math.floor(total / count) - checks;
  const by = divisor(checks);
  let from = 0;
  const blocks = Array.from({ length: count }, (_, index) => {
    const part = data.slice(from, (from += size + (index < short ? 0 : 1)));
    return { part, check: remainder(part, by) };
  });
  const result: number[] = [];
  for (let index = 0; index <= size; index++) {
    for (const { part } of blocks) if (index < part.length) result.push(part[index]!);
  }
  for (let index = 0; index < checks; index++) {
    for (const { check } of blocks) result.push(check[index]!);
  }
  return result;
}

function markPlaces(version: number, size: number) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, index) => size - 7 - index * step)];
}

function cost(grid: boolean[][]) {
  const size = grid.length;
  let result = 0;
  for (let a = 0; a < size; a++) {
    for (const read of [(b: number) => grid[a]![b], (b: number) => grid[b]![a]]) {
      let run = 1;
      for (let b = 1; b <= size; b++) {
        if (b < size && read(b) === read(b - 1)) run++;
        else {
          if (run >= 5) result += run - 2;
          run = 1;
        }
      }
    }
    for (let b = 1; a > 0 && b < size; b++) {
      const dark = grid[a]![b];
      if (grid[a - 1]![b] === dark && grid[a]![b - 1] === dark && grid[a - 1]![b - 1] === dark)
        result += 3;
    }
  }
  return result;
}

export function qrGrid(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const version = blockCount.findIndex(
    (count, index) => count > 0 && bytes.length + (index < 10 ? 2 : 3) <= dataBytes(index),
  );
  if (version < 1) return null;
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y]![x] = dark;
    fixed[y]![x] = true;
  };
  const square = (x: number, y: number, reach: number, light: number[]) => {
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        set(x + dx, y + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    }
  };
  const describe = (mask: number) => {
    let rest = mask;
    for (let step = 0; step < 10; step++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    for (let index = 0; index < 15; index++) {
      const dark = bitOf(bits, index);
      if (index < 6) set(8, index, dark);
      else if (index < 8) set(8, index + 1, dark);
      else if (index === 8) set(7, 8, dark);
      else set(14 - index, 8, dark);
      if (index < 8) set(size - 1 - index, 8, dark);
      else set(8, size - 15 + index, dark);
    }
    set(8, size - 8, true);
  };

  for (let index = 0; index < size; index++) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  square(3, 3, 4, [2, 4]);
  square(size - 4, 3, 4, [2, 4]);
  square(3, size - 4, 4, [2, 4]);
  const places = markPlaces(version, size);
  for (const x of places) {
    for (const y of places) {
      const corner = (x === 6 && (y === 6 || y === size - 7)) || (x === size - 7 && y === 6);
      if (!corner) square(x, y, 2, [1]);
    }
  }
  describe(0);
  if (version >= 7) {
    let rest = version;
    for (let step = 0; step < 12; step++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let index = 0; index < 18; index++) {
      const far = size - 11 + (index % 3);
      const near = Math.floor(index / 3);
      set(far, near, bitOf(bits, index));
      set(near, far, bitOf(bits, index));
    }
  }

  const stream = withChecks(pack(bytes, version), version);
  let next = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (fixed[y]![x] || next >= stream.length * 8) continue;
        grid[y]![x] = bitOf(stream[next >>> 3]!, 7 - (next & 7));
        next++;
      }
    }
  }

  const flip = (mask: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!fixed[y]![x] && masks[mask]!(x, y)) grid[y]![x] = !grid[y]![x];
      }
    }
    describe(mask);
  };
  let best = { mask: 0, cost: Infinity };
  for (let mask = 0; mask < masks.length; mask++) {
    flip(mask);
    const price = cost(grid);
    if (price < best.cost) best = { mask, cost: price };
    flip(mask);
  }
  flip(best.mask);
  return grid;
}

export function qrPath(grid: boolean[][]) {
  return grid
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
}

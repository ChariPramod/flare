import { describe, expect, it } from 'vitest';
import { maskOf, scrambleAt } from './scramble';

const secret = 'flare_test_a1b2c3d4e5';
const prefix = 'flare_test_';

describe('secret', () => {
  it('masks everything after the prefix at the same length', () => {
    expect(maskOf(secret, prefix)).toBe('flare_test_••••••••••');
  });
  it('settles from the start and keeps its length', () => {
    const half = scrambleAt(secret, prefix, 0.5, () => 0);
    expect(half).toBe('flare_test_a1b2caaaaa');
    expect(scrambleAt(secret, prefix, 0, () => 0)).toHaveLength(secret.length);
    expect(scrambleAt(secret, prefix, 1)).toBe(secret);
    expect(scrambleAt(secret, prefix, 3)).toBe(secret);
  });
});

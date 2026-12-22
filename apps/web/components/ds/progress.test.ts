import { expect, it } from 'vitest';
import { quotaTone } from './progress';

it('turns amber from 80% and red from 95%', () => {
  expect(quotaTone(0, 5000)).toBe('sage');
  expect(quotaTone(3999, 5000)).toBe('sage');
  expect(quotaTone(4000, 5000)).toBe('amber');
  expect(quotaTone(4749, 5000)).toBe('amber');
  expect(quotaTone(4750, 5000)).toBe('red');
  expect(quotaTone(5000, 5000)).toBe('red');
});

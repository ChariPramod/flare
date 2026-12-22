import { expect, it } from 'vitest';
import { addressProblem, expiryOf, expiryState, worksFrom } from './settings-key-parts';

const now = new Date(2026, 11, 22, 12, 0);

it.each(['203.0.113.9', '203.0.113.0/24', '2001:db8::1', '2001:db8::/32', '::1', '0.0.0.0/0'])(
  'accepts %s',
  (value) => expect(addressProblem(value)).toBeNull(),
);

it.each([
  '',
  'example.com',
  '203.0.113',
  '203.0.113.256',
  '203.0.113.0/33',
  '1.2.3.4/',
  '::1/129',
  '1.2.3.4/8/8',
])('refuses “%s”', (value) => expect(addressProblem(value)).toContain('203.0.113.9'));

it('turns a lifetime into the end of the last day', () => {
  expect(expiryOf('never', null, now)).toBeUndefined();
  expect(expiryOf('date', null, now)).toBeUndefined();
  expect(expiryOf('7', null, now)).toBe(new Date(2026, 11, 29, 23, 59, 59).toISOString());
  expect(expiryOf('year', null, now)).toBe(new Date(2027, 11, 22, 23, 59, 59).toISOString());
  expect(expiryOf('date', '2027-01-05', now)).toBe(new Date(2027, 0, 5, 23, 59, 59).toISOString());
});

it('warns in the last week of a key', () => {
  expect(expiryState(null, now)).toBe('never');
  expect(expiryState(new Date(2026, 11, 22, 11).toISOString(), now)).toBe('expired');
  expect(expiryState(new Date(2026, 11, 28).toISOString(), now)).toBe('soon');
  expect(expiryState(new Date(2027, 1, 1).toISOString(), now)).toBe('later');
});

it('says where a key works', () => {
  expect(worksFrom()).toBe('Anywhere');
  expect(worksFrom(['203.0.113.9'])).toBe('203.0.113.9');
  expect(worksFrom(['203.0.113.9', '::1'])).toBe('2 addresses');
});

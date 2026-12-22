import { expect, it } from 'vitest';
import { countOf, domainDot } from './counts';

it('leaves out empty counts and says what the number counts', () => {
  expect(countOf(undefined, 'contact')).toBeUndefined();
  expect(countOf(0, 'contact')).toBeUndefined();
  expect(countOf(1, 'contact')).toEqual({ text: '1', label: '1 contact', style: 'plain' });
  expect(countOf(8240, 'contact')).toMatchObject({
    text: (8240).toLocaleString(),
    label: `${(8240).toLocaleString()} contacts`,
  });
  expect(countOf(25, 'new test email', { more: true, style: 'attention' })).toEqual({
    text: '25+',
    label: '25+ new test emails',
    style: 'attention',
  });
});

it('shows the worst state among the domains', () => {
  const verified = { status: 'verified' };
  expect(domainDot([verified, verified])).toBe('sage');
  expect(domainDot([verified, { status: 'pending' }])).toBe('amber');
  expect(domainDot([{ status: 'pending' }, { status: 'failed' }])).toBe('red');
});

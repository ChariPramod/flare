import { expect, it } from 'vitest';
import { blockedText, contactName, contactStatus, filterQuery, readFilters } from './contacts';

const contact = {
  id: '1',
  email: 'ada@example.com',
  first_name: 'Ada',
  last_name: '',
  properties: {},
  unsubscribed: false,
  created_at: '',
};
it('puts the person’s own choice before a technical block', () => {
  expect(contactStatus(contact)).toBe('subscribed');
  expect(contactStatus({ ...contact, blocked_reason: 'complaint' })).toBe('blocked');
  expect(contactStatus({ ...contact, blocked_reason: 'manual', unsubscribed: true })).toBe(
    'unsubscribed',
  );
  expect(blockedText('complaint')).toContain('spam');
  expect(blockedText('something_new')).toBe('This address is blocked.');
  expect(contactName(contact)).toBe('Ada');
});
it('round-trips filters through the address bar and drops unknown states', () => {
  const filters = { q: 'a b&c', status: 'blocked', list_id: 'l1', segment_id: '' };
  expect(readFilters(`?${filterQuery(filters)}`)).toEqual(filters);
  expect(readFilters('?status=constructor')).toEqual({
    q: '',
    status: '',
    list_id: '',
    segment_id: '',
  });
});

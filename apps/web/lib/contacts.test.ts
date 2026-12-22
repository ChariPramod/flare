import { expect, it } from 'vitest';
import {
  blockedText,
  contactAddress,
  contactName,
  contactQuery,
  contactStatus,
  filterQuery,
  firstPlace,
  matching,
  newestFirst,
  readFilters,
  readPlace,
  readSort,
  sourceLabel,
  sourceText,
} from './contacts';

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
  const suppression = { reason: 'complaint', created_at: '' };
  expect(contactStatus({ ...contact, suppression })).toBe('blocked');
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
it('keeps the order and the place in the address bar', () => {
  const filters = { q: 'ada', status: '', list_id: '', segment_id: '' };
  const sort = { column: 'opens', direction: 'ascending' as const };
  const place = { page: 3, after: 'c50', before: '' };
  const address = contactAddress(filters, sort, place);
  expect(address).toBe('q=ada&sort=opens&order=asc&page=3&after=c50');
  expect(readSort(address)).toEqual(sort);
  expect(readPlace(address)).toEqual(place);
  expect(contactAddress(filters, newestFirst, firstPlace)).toBe('q=ada');
});
it('starts at the first page when the address names no known place or order', () => {
  expect(readPlace('?page=4')).toEqual(firstPlace);
  expect(readPlace('?page=1&after=c1')).toEqual(firstPlace);
  expect(readSort('?sort=password&order=asc')).toEqual(newestFirst);
});
it('asks the server for the same people as the filters show', () => {
  const filters = { q: ' ada ', status: 'blocked', list_id: 'l1', segment_id: '' };
  expect(matching(filters)).toEqual({ search: 'ada', status: 'blocked', list_id: 'l1' });
  expect(contactQuery(filters, newestFirst, { after: '', before: 'c1' })).toBe(
    'search=ada&status=blocked&list_id=l1&sort=created_at&order=desc&before=c1',
  );
});
it('names where consent came from in plain words', () => {
  expect(sourceLabel('import')).toBe('Import');
  expect(sourceLabel(null)).toBe('Not recorded');
  expect(sourceText('recipient')).toContain('chose');
  expect(sourceText('something_new')).toContain('no record');
});

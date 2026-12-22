import { expect, it } from 'vitest';
import { readLogQuery } from './log-query';

const read = (address: string) => readLogQuery(new URLSearchParams(address));
const key = '00000000-0000-4000-8000-0000000000f1';

it('shows the requests of your own code first', () => {
  const query = read('');
  expect(query.source).toBe('key');
  expect(Object.fromEntries(query.request)).toEqual({ source: 'key', limit: '25', page: '1' });
  expect(query.filtered).toBe(false);
});

it('asks for one key without a source, whatever the address says', () => {
  const { request, byKey } = read(`api_key_id=${key}&source=dashboard&path=/emails*`);
  expect(byKey).toBe(true);
  expect(request.get('api_key_id')).toBe(key);
  expect(request.get('path')).toBe('/emails*');
  expect(request.has('source')).toBe(false);
});

it('looks everywhere when a link names an address and nothing else', () => {
  expect(read('path=/webhooks/w1*').source).toBe('all');
  expect(read('path=/webhooks/w1*&source=key').request.get('source')).toBe('key');
});

it('drops values the server refuses', () => {
  const { request, chosen } = read('api_key_id=1&path=emails&method=FETCH&status=900&source=all');
  expect(chosen).toEqual([]);
  expect(Object.fromEntries(request)).toEqual({ limit: '25', page: '1' });
});

it('asks for groups of errors only by key, address and day', () => {
  expect(read(`view=errors&api_key_id=${key}&status=422`).shared).toEqual({ api_key_id: key });
});

it('follows new requests on the first page only', () => {
  expect(read('live=1').live).toBe(true);
  expect(read('live=1&page=2').live).toBe(false);
});

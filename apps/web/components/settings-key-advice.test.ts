import { expect, it } from 'vitest';
import { keyAdvice } from './settings-key-advice';
import type { ApiKey } from './settings-key-parts';

const now = new Date('2026-12-22T12:00:00Z');
const key = (rest: Partial<ApiKey>): ApiKey => ({
  id: 'key',
  name: 'CI',
  prefix: 'fl_1234',
  permission: 'sending_access',
  domain_id: null,
  can_manage_keys: false,
  allow_publish: false,
  allowed_ips: [],
  created_at: '2026-12-01T12:00:00Z',
  last_used_at: '2026-12-21T12:00:00Z',
  last_used_ip: null,
  expires_at: null,
  status: 'active',
  revoked_at: null,
  replaced_by: null,
  ...rest,
});
const ids = (rest: Partial<ApiKey>, use?: Parameters<typeof keyAdvice>[2]) =>
  keyAdvice(key(rest), now, use).map(({ id }) => id);

it('stays quiet about a key that is fine', () => {
  expect(ids({})).toEqual([]);
  expect(ids({ created_at: '2026-12-20T12:00:00Z', last_used_at: null })).toEqual([]);
  expect(ids({ permission: 'full_access' }, { requests: 0, sends: 0 })).toEqual([]);
});

it('points out keys that are unused, old or too powerful', () => {
  expect(ids({ last_used_at: null })).toEqual(['unused']);
  expect(ids({ last_used_at: '2026-09-01T12:00:00Z' })).toEqual(['unused']);
  expect(ids({ created_at: '2025-11-01T12:00:00Z' })).toEqual(['old']);
  expect(ids({ permission: 'full_access' }, { requests: 4, sends: 4 })).toEqual(['wide']);
  expect(ids({ permission: 'full_access' }, { requests: 4, sends: 3 })).toEqual([]);
  expect(ids({ permission: 'full_access', can_manage_keys: true })).toEqual(['wide']);
});

it('says nothing about a key that has ended', () => {
  expect(ids({ status: 'revoked', last_used_at: null })).toEqual([]);
});

import { expect, it } from 'vitest';
import {
  connectedFilter,
  connectionKinds,
  countText,
  hrefOf,
  kindNames,
  splitConnections,
  type Connection,
} from './connections';

const item = (change: Partial<Connection>): Connection => ({
  kind: 'email',
  id: null,
  parent_id: null,
  name: null,
  status: null,
  at: null,
  count: null,
  more: false,
  filter: {},
  ...change,
});

it('opens one object, or a list filtered to it', () => {
  expect(hrefOf('domain', { id: 'd1' })).toBe('/domains/d1');
  expect(hrefOf('email', { filter: { domain_id: 'd1' } })).toBe('/emails?domain_id=d1');
  expect(hrefOf('api-key', { id: 'k1' })).toBe('/api-keys?key=k1');
  expect(hrefOf('contact', { id: 'c1' })).toBe('/audience/contacts/c1');
  expect(hrefOf('suppression', { id: 's1', name: 'a+b@example.com' })).toBe(
    '/suppressions?address=a%2Bb%40example.com',
  );
  expect(hrefOf('subscriber', { id: 'user/7' })).toBe('/subscribers/user%2F7');
});

it('opens what lives inside another object', () => {
  expect(hrefOf('webhook-delivery', { id: 'x', parent_id: 'w1' })).toBe('/webhooks/w1?delivery=x');
  expect(hrefOf('webhook-delivery', { parent_id: 'w1', filter: { status: 'failed' } })).toBe(
    '/webhooks/w1?status=failed',
  );
  expect(hrefOf('automation-run', { id: 'r1', parent_id: 'a1' })).toBe('/automations/runs/r1');
  expect(hrefOf('automation-run', { parent_id: 'a1' })).toBe('/automations/a1?tab=runs');
  expect(hrefOf('workflow-run', { id: 'r1', parent_id: 'order' })).toBe(
    '/activity/r1?workflow=order',
  );
  expect(hrefOf('inbox-thread', { id: 't1', parent_id: 'i1' })).toBe('/inboxes/i1/t1');
  expect(hrefOf('translation', { id: 'fr', parent_id: 'order' })).toBe(
    '/translations?workflow=order&locale=fr',
  );
});

it('has an address for every kind', () => {
  for (const kind of connectionKinds) {
    expect(hrefOf(kind)).toMatch(/^\/[a-z/-]+$/);
    expect(hrefOf(kind, { id: 'x' })).toContain('x');
  }
});

it('keeps missing relations apart and names each once', () => {
  const { present, missing } = splitConnections([
    item({ kind: 'domain', id: 'd1' }),
    item({ kind: 'webhook-delivery', count: 0 }),
    item({ kind: 'webhook-delivery', count: 0, filter: { status: 'failed' } }),
    item({ count: 4 }),
    item({ count: 0, filter: { status: 'bounced' } }),
  ]);
  expect(present.map(({ kind }) => kind)).toEqual(['domain', 'email']);
  expect(missing.map(({ kind }) => kind)).toEqual(['webhook-delivery']);
});

it('says when a count is a lower bound', () => {
  expect(countText({ count: 1000, more: true }, kindNames.email)).toBe('1,000+ emails');
  expect(countText({ count: 3, more: false }, kindNames.log)).toBe('3 API requests');
  expect(countText({ count: 1, more: false }, kindNames.email)).toBe('1 email');
});

it('reads only the filters a page knows', () => {
  const params = new URLSearchParams('domain_id=d1&q=x&api_key_id=');
  expect(connectedFilter(params, ['domain_id', 'api_key_id'])).toEqual({ domain_id: 'd1' });
});

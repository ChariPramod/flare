import { expect, it } from 'vitest';
import { auditHref, predicate, tellByDay, type AuditEntry } from './settings-audit';

const now = new Date(2026, 11, 22, 12, 0);
const entry = (action: string, rest: Partial<AuditEntry> = {}): AuditEntry => ({
  id: `${action}-${rest.created_at ?? ''}`,
  action,
  actor: { type: 'person', id: 'owner', name: 'Pareto owner' },
  resource_id: null,
  created_at: new Date(2026, 11, 22, 9, 5).toISOString(),
  ...rest,
});
const named = (type: string, name: string | null) => ({
  resource_id: 'one',
  resource: { type, id: 'one', name },
});

it.each([
  [entry('automation.updated'), 'updated an automation'],
  [entry('api_key.revoked', named('api_key', 'CI')), 'revoked the API key “CI”'],
  [
    entry('member.role_changed', { ...named('member', 'Ana'), metadata: { role: 'developer' } }),
    'changed the role of Ana to editor',
  ],
  [entry('member.removed', named('member', null)), 'removed someone from the team'],
  [
    entry('suppression.created', { metadata: { email: 'a@example.com' } }),
    'stopped email to a@example.com',
  ],
  [
    entry('template.version_created', { metadata: { version: 3 } }),
    'saved version 3 of a template',
  ],
  [entry('dead_letter.automation.redriven'), 'tried a failed operation again'],
  [entry('alert_rule.created'), 'created an alert'],
  [entry('topic_group.created'), 'created a topic group'],
  [
    entry('member.invited', { metadata: { email: 'a@example.com' } }),
    'invited a@example.com to the team',
  ],
  [
    entry('member.invitation_revoked', named('invitation', 'a@example.com')),
    'revoked the invitation of a@example.com',
  ],
  [entry('session.revoked', { metadata: { others: true } }), 'signed out all their other devices'],
  [entry('subscribers.imported', { resource_id: '1200' }), 'imported 1,200 subscribers'],
  [
    entry('suppressions.imported', { metadata: { added: 1 } }),
    'stopped email to 1 imported address',
  ],
])('tells what happened: $0.action', (row, words) => {
  expect(predicate(row)).toBe(words);
});

it('groups by day, joins repeats and names who did it', () => {
  const yesterday = new Date(2026, 11, 21, 18, 30).toISOString();
  const days = tellByDay(
    [
      entry('automation.updated', { id: '1' }),
      entry('automation.updated', { id: '2' }),
      entry('webhook.created', { id: '3', actor: { type: 'api_key', id: 'key', name: 'CI' } }),
      entry('workflow.failed', {
        id: '4',
        actor: { type: 'system', id: null, name: null },
        created_at: yesterday,
      }),
    ],
    now,
  );
  expect(days.map(({ label }) => label)).toEqual(['Today', 'Yesterday']);
  expect(days[0]!.items).toMatchObject([
    { who: 'Pareto owner', what: 'updated an automation', times: 2, time: '09:05' },
    { who: 'API key “CI”', what: 'created a webhook', times: 1 },
  ]);
  expect(days[1]!.items[0]).toMatchObject({ who: 'Flare', time: '18:30', failed: true });
});

it.each([
  [entry('api_key.revoked', named('api_key', 'CI')), '/api-keys?key=one'],
  [entry('domain.verified', named('domain', 'example.com')), '/domains/one'],
  [entry('domain.deleted', named('domain', 'example.com')), undefined],
  [entry('template.updated', named('template', null)), undefined],
  [entry('settings.updated'), '/settings/sending'],
  [entry('member.invited'), '/team'],
  [entry('workflow.updated', { resource_id: 'order-shipped' }), '/workflows/order-shipped'],
  [
    entry('suppression.created', { metadata: { email: 'a@example.com' } }),
    '/suppressions?address=a%40example.com',
  ],
])('links to what changed: $0.action', (row, href) => {
  expect(auditHref(row)).toBe(href);
});

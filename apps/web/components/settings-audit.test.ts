import { expect, it } from 'vitest';
import { kindLabel, predicate, tellByDay, type AuditEntry } from './settings-audit';

const now = new Date(2026, 11, 22, 12, 0);
const entry = (action: string, rest: Partial<AuditEntry> = {}): AuditEntry => ({
  id: `${action}-${rest.created_at ?? ''}`,
  actor_id: 'owner',
  action,
  resource_id: null,
  created_at: new Date(2026, 11, 22, 9, 5).toISOString(),
  ...rest,
});
const names = new Map([
  ['owner', 'Pareto owner'],
  ['ana', 'Ana'],
  ['key', 'CI'],
]);

it.each([
  [entry('automation.updated'), 'updated an automation'],
  [entry('api_key.revoked', { resource_id: 'key' }), 'revoked the API key “CI”'],
  [
    entry('member.role_changed', { resource_id: 'ana', metadata: { role: 'developer' } }),
    'changed the role of Ana to editor',
  ],
  [entry('member.removed', { resource_id: 'gone' }), 'removed someone from the team'],
  [
    entry('suppression.created', { metadata: { email: 'a@example.com' } }),
    'stopped email to a@example.com',
  ],
  [
    entry('template.version_created', { metadata: { version: 3 } }),
    'saved version 3 of a template',
  ],
  [entry('dead_letter.automation.redriven'), 'tried a failed operation again'],
  [entry('alert_rule.created'), 'created an alert rule'],
])('tells what happened: $0.action', (row, words) => {
  expect(predicate(row, names)).toBe(words);
});

it('groups by day, joins repeats and names who did it', () => {
  const yesterday = new Date(2026, 11, 21, 18, 30).toISOString();
  const days = tellByDay(
    [
      entry('automation.updated', { id: '1' }),
      entry('automation.updated', { id: '2' }),
      entry('webhook.created', { id: '3', actor_id: 'unknown' }),
      entry('workflow.failed', { id: '4', actor_id: null, created_at: yesterday }),
    ],
    names,
    names,
    now,
  );
  expect(days.map(({ label }) => label)).toEqual(['Today', 'Yesterday']);
  expect(days[0]!.items).toMatchObject([
    { who: 'Pareto owner', what: 'updated an automation', times: 2, time: '09:05' },
    { who: 'Someone', what: 'created a webhook', times: 1 },
  ]);
  expect(days[1]!.items[0]).toMatchObject({ who: 'Flare', time: '18:30', failed: true });
});

it('names a type it does not know', () => {
  expect(kindLabel('api_key')).toBe('API keys');
  expect(kindLabel('alert_rule')).toBe('Alert rule');
});

import { expect, it } from 'vitest';
import { byDay, happened, sentence, unusedKeys } from './activity';

const now = new Date(2026, 11, 22, 15, 0);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const row = (id: string, action: string, created_at: string) => ({
  id,
  action,
  created_at,
  resource_id: null,
});

it('says what happened in plain words', () => {
  expect(sentence('automation.updated')).toBe('Automation updated');
  expect(sentence('api_key.created')).toBe('API key created');
  expect(sentence('receiving_rule.deleted')).toBe('Receiving rule deleted');
});
it('groups by day and folds the same event in a row', () => {
  const groups = happened(
    [
      row('1', 'webhook.failed', at(22, 11)),
      row('2', 'webhook.failed', at(22, 10)),
      row('3', 'domain.verified', at(22, 9)),
      row('4', 'webhook.created', at(21, 9)),
      row('5', 'team.invited', at(12, 9)),
    ],
    now,
    3,
  );
  expect(
    groups.map(({ label, items }) => [label, items.map((item) => `${item.id}×${item.times}`)]),
  ).toEqual([
    ['Today', ['1×2', '3×1']],
    ['Yesterday', ['4×1']],
  ]);
  expect(groups[0]!.items[0]!.failed).toBe(true);
});
it('keeps older days under their date', () => {
  expect(byDay([row('1', 'a.b', at(12, 9))], now)[0]!.label).toMatch(/12/);
});
it('counts keys that nobody used for 90 days', () => {
  const key = { created_at: at(1, 9), last_used_at: null, revoked_at: null };
  const old = new Date(2026, 5, 1).toISOString();
  expect(
    unusedKeys(
      [
        key,
        { ...key, created_at: old },
        { ...key, created_at: old, last_used_at: at(20, 9) },
        { ...key, created_at: old, revoked_at: at(2, 9) },
      ],
      now.getTime(),
    ),
  ).toBe(1);
});

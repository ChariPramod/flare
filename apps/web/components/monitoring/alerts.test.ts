import { expect, it } from 'vitest';
import { testVerdict, type RuleTest } from './alerts';

const test = (more: Partial<RuleTest>): RuleTest => ({
  unit: 'percent',
  alert_count: 0,
  alerts: [],
  highest_value: 1.2,
  highest_at: '2026-12-20T10:00:00.000Z',
  note: null,
  ...more,
});

it('says whether a rule is quiet, useful or noisy', () => {
  expect(testVerdict(test({}))).toMatchObject({
    tone: 'sage',
    text: 'Quiet. It would not have alerted, the value reached 1.2% at most.',
  });
  expect(testVerdict(test({ alert_count: 1, highest_value: 6 }))).toMatchObject({
    tone: 'blue',
    text: 'It would have alerted once. The value reached 6%.',
  });
  expect(testVerdict(test({ alert_count: 8 }))).toMatchObject({ tone: 'amber' });
  expect(testVerdict(test({ highest_value: null })).text).toContain('not enough email');
});

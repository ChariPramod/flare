import { describe, expect, it } from 'vitest';
import type { WorkflowRow } from '../../lib/api';
import { dependents, inOrder, lastResult, withoutIt } from './integration-use';
import type { Integration } from './providers';

const integration = (values: Partial<Integration>): Integration => ({
  id: 'one',
  identifier: 'one',
  name: 'One',
  provider: 'twilio',
  channel: 'sms',
  active: true,
  is_primary: false,
  priority: 0,
  conditions: null,
  credentials: [],
  created_at: '2026-12-01T00:00:00Z',
  ...values,
});
const workflow = (id: string, active: boolean, steps: [string, Record<string, unknown>][]) =>
  ({
    identifier: id,
    definition: {
      name: id,
      active,
      steps: steps.map(([type, controlValues]) => ({ type, controlValues })),
    },
  }) as unknown as WorkflowRow;

it('finds the active workflows that need a provider of the channel', () => {
  const rows = [
    workflow('code', true, [['sms', {}]]),
    workflow('off', false, [['sms', {}]]),
    workflow('own-sender', true, [['email', { from: 'a@b.example' }]]),
    workflow('no-sender', true, [['email', {}]]),
  ];
  expect(dependents('sms', rows).map(({ id }) => id)).toEqual(['code']);
  expect(dependents('email', rows).map(({ id }) => id)).toEqual(['no-sender']);
});

it('puts the primary first, then the lowest number, then the oldest', () => {
  const rows = [
    integration({ id: 'late', priority: 1, created_at: '2026-12-02T00:00:00Z' }),
    integration({ id: 'early', priority: 1 }),
    integration({ id: 'off', active: false }),
    integration({ id: 'lead', priority: 9, is_primary: true }),
    integration({ id: 'mail', channel: 'email' }),
  ];
  expect(inOrder('sms', rows).map(({ id }) => id)).toEqual(['lead', 'early', 'late']);
});

describe('what happens without it', () => {
  const row = integration({});
  const used = [{ id: 'code', name: 'Code' }];
  const says = (rows: Integration[], needed = used) => withoutIt(row, rows, needed);
  it('names the one that takes over', () => {
    expect(says([row, integration({ id: 'two', name: 'Two' })])).toEqual({
      stops: false,
      text: 'The SMS steps in 1 workflow go through Two instead.',
    });
  });
  it('says when messages stop', () => {
    expect(says([row])).toMatchObject({ stops: true });
    const narrow = integration({ id: 'two', conditions: { '==': [{ var: 'a' }, 1] } });
    expect(says([row, narrow])).toMatchObject({ stops: true });
  });
  it('says when nobody notices', () => {
    expect(says([row], [])).toMatchObject({ stops: false });
    expect(withoutIt(integration({ active: false }), [], used)).toMatchObject({ stops: false });
  });
});

it('says how the last messages went', () => {
  expect(lastResult(integration({}))).toBe('Not used by a workflow yet.');
  const used = { last_used_at: '2026-12-22T00:00:00Z', sent_30d: 1, failed_30d: 0 };
  expect(lastResult(integration(used))).toBe('1 message sent and 0 failed in 30 days.');
  expect(lastResult(integration({ ...used, failed_30d: 2, last_error: 'Refused' }))).toBe(
    'The last message failed. 1 message sent and 2 failed in 30 days.',
  );
});

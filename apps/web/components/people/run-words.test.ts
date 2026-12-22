import { describe, expect, it } from 'vitest';
import type { RunDetail, RunStep } from '../workflows/run-text';
import { summarize, waysOut, whyText } from './run-words';

const step = (values: Partial<RunStep>): RunStep => ({
  id: 'mail',
  name: 'Mail',
  type: 'email',
  status: 'completed',
  started_at: null,
  completed_at: null,
  output: null,
  error: null,
  ...values,
});
const run = (values: Partial<RunDetail>): RunDetail => ({
  id: 'run',
  workflow_id: 'welcome',
  subscriber_id: 'ada/1',
  transaction_id: 'transaction',
  status: 'completed',
  status_reason: null,
  error: null,
  next_step_at: null,
  created_at: '2026-12-22T09:00:00Z',
  completed_at: null,
  payload: {},
  overrides: {},
  context: {},
  merged_into: null,
  steps: [],
  ...values,
});
const skipped = (output: RunStep['output']) => step({ status: 'skipped', output });
const failed = (code: string) => step({ status: 'failed', error: { code, message: code } });

describe('why a step did not reach the person', () => {
  it('says whose choice turned the channel off', () => {
    const why = (source: string) =>
      whyText(skipped({ reason: 'preference', preference: { source } }), run({}));
    expect(why('subscriber global')).toBe(
      'Skipped, because Email is off for this person: their own choice for every workflow',
    );
    expect(why('workflow preference')).toContain('the setting of the workflow');
    expect(why('something new')).toBe('Skipped, because Email is off for this person');
  });
  it('tells a step the run never reached apart from one that was skipped', () => {
    expect(whyText(skipped(null), run({ status_reason: 'merged' }))).toContain('earlier digest');
    expect(whyText(skipped(null), run({ status_reason: 'throttled' }))).toContain('throttle');
    expect(whyText(skipped(null), run({ status: 'failed' }))).toContain('ended before');
    expect(whyText(skipped({ reason: 'no_email_address' }), run({}))).toContain('no email address');
  });
  it('leads to the page where it can be put right, once each', () => {
    const steps = [
      skipped({ reason: 'no_email_address' }),
      skipped({ reason: 'no_phone_number' }),
      failed('integration_missing'),
      failed('domain_not_verified'),
      failed('render_failed'),
      step({
        id: 'text',
        type: 'sms',
        status: 'failed',
        error: { code: 'provider_unreachable', message: '' },
      }),
    ];
    expect(waysOut(run({ steps })).map(({ href }) => href)).toEqual([
      '/subscribers/ada%2F1',
      '/integrations?channel=email',
      '/domains',
      '/workflows/welcome?step=mail',
      '/integrations?channel=sms',
    ]);
    expect(waysOut(run({ merged_into: 'other' }))).toMatchObject([
      { href: '/activity/other?workflow=welcome' },
    ]);
    expect(waysOut(run({ steps: [skipped({ reason: 'condition' })] }))).toEqual([]);
  });
});

it('sums up what was sent and what was not', () => {
  const inbox = step({ id: 'inbox', type: 'in_app' });
  expect(summarize(run({ steps: [inbox, failed('x')] }))).toBe('Sent: In-app. Not sent: Email.');
  expect(summarize(run({ steps: [failed('x')] }))).toBe('Not sent: Email.');
  expect(summarize(run({ status: 'running', steps: [inbox, step({ status: 'pending' })] }))).toBe(
    'Sent so far: In-app.',
  );
  expect(summarize(run({ steps: [step({ type: 'delay' })] }))).toContain('no step that writes');
  expect(summarize(run({ status_reason: 'merged' }))).toContain('joined a digest');
});

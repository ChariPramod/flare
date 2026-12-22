import { expect, it } from 'vitest';
import type { RunStep } from '../workflows/run-text';
import { publicStatus, stepText } from './run-text';

const step = (change: Partial<RunStep>): RunStep => ({
  id: 'a',
  name: 'a',
  type: 'send_email',
  status: 'completed',
  started_at: '2026-12-22T09:00:00Z',
  completed_at: null,
  output: null,
  error: null,
  ...change,
});

it('tells what each step of a run did', () => {
  expect(stepText(step({ output: { to: 'ada@example.org' } }))).toBe('Sent to ada@example.org');
  expect(stepText(step({ status: 'skipped', output: { reason: 'unsubscribed' } }))).toBe(
    'Skipped, because this contact unsubscribed',
  );
  expect(stepText(step({ type: 'condition', output: { condition_met: false } }))).toBe(
    'The answer was no',
  );
  expect(stepText(step({ type: 'wait_for_event', output: { received: false } }))).toBe(
    'Time was up',
  );
  expect(stepText(step({ status: 'skipped', started_at: null }))).toBe('Not on this path');
  expect(stepText(step({ status: 'pending', started_at: null }))).toBe('Not started');
});

it('uses one set of words for the status of a run', () => {
  expect(['queued', 'waiting', 'canceled', 'failed'].map(publicStatus)).toEqual([
    'running',
    'running',
    'cancelled',
    'failed',
  ]);
});

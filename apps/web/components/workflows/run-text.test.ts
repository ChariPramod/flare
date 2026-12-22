import { describe, expect, it } from 'vitest';
import {
  canRetry,
  fixFor,
  lasted,
  personTitle,
  runPerson,
  runStatus,
  stepText,
  type RunStep,
} from './run-text';

const now = new Date('2026-12-22T10:00:00');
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

describe('the words of a run', () => {
  it('says what a step did, or why it did nothing', () => {
    expect(stepText(step({ output: { to: ['ada@example.org'], subject: 'Hello' } }))).toBe(
      'Sent to ada@example.org: Hello',
    );
    expect(stepText(step({ status: 'skipped', output: { reason: 'no_email_address' } }))).toBe(
      'Skipped, because this person has no email address',
    );
    expect(stepText(step({ status: 'skipped', output: { reason: 'something_new' } }))).toBe(
      'Skipped, because something new',
    );
    expect(stepText(step({ status: 'pending' }))).toBe('Not started');
    expect(stepText(step({ status: 'pending' }), true)).toBe('Not reached');
  });

  it('says when a waiting step goes on', () => {
    const later = new Date('2026-12-22T12:30:00').toISOString();
    expect(stepText(step({ status: 'waiting', resumes_at: later }), false, now)).toMatch(
      /^Continues today at /,
    );
    expect(
      stepText(
        step({ status: 'waiting', resumes_at: later, error: { code: 'x', message: 'y' } }),
        false,
        now,
      ),
    ).toMatch(/^Tries again today at /);
    expect(
      stepText(step({ status: 'waiting', resumes_at: '2026-01-01T00:00:00Z' }), false, now),
    ).toBe('Continues any moment now');
  });

  it('names what to change', () => {
    expect(fixFor({ code: 'sender_missing', message: '' }, 'Shipping email')).toBe(
      'Set the “From” address of the step “Shipping email”.',
    );
    expect(fixFor({ code: 'unknown', message: '' })).toBeUndefined();
  });

  it('tells a waiting run from a running one', () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(runStatus({ status: 'running', next_step_at: later }).text).toBe('Waiting');
    expect(runStatus({ status: 'running', next_step_at: null }).text).toBe('Running');
  });

  it('offers a retry for thirty days', () => {
    const at = now.getTime();
    const ended = (days: number) => new Date(at - days * 86_400_000).toISOString();
    expect(canRetry({ status: 'failed', completed_at: ended(2) }, at)).toBe(true);
    expect(canRetry({ status: 'failed', completed_at: ended(31) }, at)).toBe(false);
    expect(canRetry({ status: 'completed', completed_at: ended(2) }, at)).toBe(false);
  });

  it('names a person, and says so when the person was deleted', () => {
    const gone = 'deleted-0f0f0f0f-1111-4222-8333-444444444444';
    expect(runPerson({ subscriber_id: 'user_1' })).toBe('user_1');
    expect(personTitle({ subscriber_id: 'deleted-account' })).toBe('deleted-account');
    expect(personTitle({ subscriber_id: gone })).toBe('Deleted person');
    expect(canRetry({ status: 'failed', completed_at: null, subscriber_id: gone })).toBe(false);
  });

  it('writes how long something took', () => {
    expect(lasted('2026-01-01T00:00:00Z', '2026-01-01T00:00:00.120Z')).toBe('120 ms');
    expect(lasted('2026-01-01T00:00:00Z', '2026-01-01T02:05:00Z')).toBe('2 h 5 min');
    expect(lasted(null, null)).toBeUndefined();
  });
});

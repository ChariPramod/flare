import { describe, expect, it } from 'vitest';
import {
  firstSteps,
  needsAttention,
  nextStep,
  weekOf,
  type Domain,
  type Email,
  type SendingPolicy,
} from './state';

const policy = (more: Partial<SendingPolicy> = {}): SendingPolicy => ({
  state: 'approved',
  daily_limit: 100,
  per_minute_limit: 10,
  usage: { reserved: 0, sent_24h: 0 },
  feedback: { recipients_24h: 0, hard_bounces: 0, complaints: 0, unknown: 0 },
  ...more,
});
const ready: Domain = {
  id: 'd1',
  name: 'acme.test',
  status: 'verified',
  sending: true,
  readiness: { blockers: [], transports: [{ ready: true, blockers: [] }] },
};
const seen = { domains: [ready], writable: true };

describe('the next step', () => {
  it('puts a suspension before everything else', () => {
    expect(nextStep({ ...seen, policy: policy({ state: 'suspended' }) })).toMatchObject({
      href: '/emails?status=held',
      attention: true,
    });
  });
  it('asks for a domain, then for its checks', () => {
    expect(nextStep({ ...seen, domains: [], policy: policy() })).toMatchObject({
      label: 'Set up a domain',
      setup: true,
    });
    expect(nextStep({ domains: [], policy: policy(), writable: false })!.label).toBe(
      'Open domains',
    );
    const blocked = { ...ready, readiness: { blockers: ['route'], transports: [] } };
    expect(nextStep({ ...seen, domains: [blocked], policy: policy() })!.label).toBe(
      'See what is missing',
    );
  });
  it('names a full allowance, and says nothing when nothing is wrong', () => {
    const full = policy({ usage: { reserved: 40, sent_24h: 60 } });
    expect(nextStep({ ...seen, policy: full })!.title).toBe('Your allowance is used up.');
    expect(nextStep({ ...seen, policy: policy() })).toBeUndefined();
  });
});

describe('the first steps', () => {
  it('reads each step from what exists', () => {
    const waiting = { ...ready, status: 'pending' };
    const doneOf = (keys: number, domains: Domain[]) =>
      firstSteps({ keys, domains }).map(({ done }) => done);
    expect(doneOf(0, [])).toEqual([false, false, false]);
    expect(doneOf(1, [waiting, ready])).toEqual([true, true, false]);
    expect(firstSteps({ keys: 1, domains: [waiting] })[1]).toMatchObject({
      done: false,
      href: '/domains/d1',
      action: 'Finish setup',
    });
  });
});

it('finds every kind of email that did not arrive', () => {
  const email = (status: string) => ({ status }) as Email;
  expect(
    ['held', 'failed', 'bounced', 'suppressed', 'complained'].map(email).every(needsAttention),
  ).toBe(true);
  expect(['sent', 'delivered', 'queued'].map(email).some(needsAttention)).toBe(false);
});

it('adds the last seven days up, with a zero for a quiet day', () => {
  const now = new Date(2026, 11, 22, 15);
  const row = (day: number, more: object) => ({
    ...{
      sent: 0,
      delivered: 0,
      bounced: 0,
      failed: 0,
      suppressed: 0,
      unique_opened: 0,
      unsubscribed: 0,
    },
    period: `2026-12-${day}`,
    ...more,
  });
  const week = weekOf(
    [
      row(15, { sent: 9 }),
      row(16, { sent: 4, delivered: 3, bounced: 1 }),
      row(22, { sent: 5, delivered: 2, failed: 1, suppressed: 2 }),
    ],
    now,
  );
  expect(week.days[0]).toBe('2026-12-16');
  expect(week.days.at(-1)).toBe('2026-12-22');
  expect(week.sent).toEqual([4, 0, 0, 0, 0, 0, 5]);
  expect(week.delivered).toEqual([3, 0, 0, 0, 0, 0, 2]);
  expect(week.lost).toEqual([1, 0, 0, 0, 0, 0, 3]);
});

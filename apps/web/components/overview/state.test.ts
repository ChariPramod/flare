import { describe, expect, it } from 'vitest';
import { firstSteps, nextStep, type Domain, type Email, type SendingPolicy } from './state';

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
const held = { id: 'e1', status: 'held' } as Email;
const seen = { domains: [ready], emails: [] as Email[], writable: true, production: false };

describe('the next step', () => {
  it('puts a suspension before everything else', () => {
    expect(nextStep({ ...seen, policy: policy({ state: 'suspended' }) }).label).toBe(
      'Review held emails',
    );
  });
  it('asks for a domain, then for its checks', () => {
    expect(nextStep({ ...seen, domains: [], policy: policy() })).toMatchObject({
      label: 'Set up a domain',
      setup: true,
    });
    expect(nextStep({ ...seen, domains: [], policy: policy(), writable: false }).label).toBe(
      'Review domains',
    );
    const blocked = { ...ready, readiness: { blockers: ['route'], transports: [] } };
    expect(nextStep({ ...seen, domains: [blocked], policy: policy() }).label).toBe(
      'Review sender checks',
    );
  });
  it('names a full allowance before held messages', () => {
    const full = policy({ usage: { reserved: 40, sent_24h: 60 } });
    expect(nextStep({ ...seen, policy: full, emails: [held] }).title).toMatch(/fully allocated/);
    expect(nextStep({ ...seen, policy: policy(), emails: [held] }).title).toMatch(/A few messages/);
  });
  it('offers building only where building is possible', () => {
    expect(nextStep({ ...seen, policy: policy() }).label).toBe('Build a workflow');
    expect(nextStep({ ...seen, policy: policy(), production: true }).label).toBe(
      'Explore workflows',
    );
  });
});

describe('the first steps', () => {
  it('reads each step from what exists', () => {
    const waiting = { ...ready, status: 'pending' };
    expect(firstSteps({ keys: 0, domains: [], sent: false }).map(({ done }) => done)).toEqual([
      false,
      false,
      false,
    ]);
    const [key, domain] = firstSteps({ keys: 1, domains: [waiting], sent: false });
    expect(key!.done).toBe(true);
    expect(domain).toMatchObject({ done: false, href: '/domains/d1', action: 'Finish setup' });
    expect(
      firstSteps({ keys: 1, domains: [waiting, ready], sent: true }).every(({ done }) => done),
    ).toBe(true);
  });
});

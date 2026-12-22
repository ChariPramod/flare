import { expect, it } from 'vitest';
import { explain } from './email-timeline';
import { holdReason } from './hold-reasons';

it('says in plain words why an email waits and what to do', () => {
  expect(holdReason('domain_unverified')).toMatchObject({
    short: 'Domain not verified',
    href: '/domains',
  });
  expect(holdReason('spf_not_passing').short).toBe('SPF record not verified');
  expect(holdReason('recipient_quota_exhausted').next).toContain('Nothing to do');
});

it('still reads well for a reason it does not know', () => {
  expect(holdReason('new_policy_check')).toMatchObject({
    short: 'New policy check',
    meaning: 'New policy check.',
  });
});

it('gives the timeline the same explanation', () => {
  const at = '2026-12-22T10:00:00Z';
  const held = { at, type: 'email.held', summary: 'Held' };
  expect(explain({ ...held, data: { reason: 'credential_unavailable' } })?.href).toBe('/api-keys');
  expect(explain(held)?.meaning).toContain('has not sent it yet');
});

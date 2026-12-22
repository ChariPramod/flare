import { expect, it } from 'vitest';
import { campaignResults, checklist, sendingState } from './campaign-home';
import type { HomeCampaign, HomeDomain, SendingPolicy } from './campaign-home';

const policy: SendingPolicy = {
  state: 'approved',
  marketing_enabled: true,
  daily_limit: 100,
  usage: { reserved: 10, sent_24h: 20 },
};
const domain: HomeDomain = { id: 'd', name: 'acme.test', status: 'verified', sending: true };
const none = {
  total: 0,
  subscribed: 0,
  unsubscribed: 0,
  blocked: 0,
  added_30d: 0,
  unsubscribed_30d: 0,
};
const campaign: HomeCampaign = {
  id: 'c',
  name: 'Launch',
  status: 'draft',
  scheduled_at: null,
  created_at: '2026-12-01T00:00:00Z',
};
const done = (...input: Parameters<typeof checklist>) =>
  checklist(...input)
    .filter((step) => step.done)
    .map((step) => step.id);

it('marks only what is really finished', () => {
  expect(done({ ...policy, state: 'pending_review' }, [], none, [])).toEqual([]);
  expect(done({ ...policy, marketing_enabled: false }, [domain], none, [campaign])).toEqual([
    'domain',
  ]);
  expect(
    done(policy, [{ ...domain, status: 'pending' }], { ...none, total: 1 }, [campaign]),
  ).toEqual(['approval', 'contacts']);
  expect(done(policy, [domain], { ...none, total: 1 }, [{ ...campaign, status: 'sent' }])).toEqual([
    'approval',
    'domain',
    'contacts',
    'campaign',
  ]);
});
it('points an unfinished domain to its own page', () => {
  const step = checklist(policy, [{ ...domain, status: 'pending' }], none, [])[1]!;
  expect(step.href).toBe('/domains/d');
  expect(step.help).toContain('acme.test');
});
it('says in one label whether a campaign can go out', () => {
  expect(sendingState(policy, [domain])).toMatchObject({
    label: 'Ready to send',
    text: '70 of 100 daily emails left.',
  });
  expect(sendingState(policy, []).label).toBe('Domain needed');
  expect(sendingState({ ...policy, state: 'suspended' }, [domain]).label).toBe('Paused');
  expect(sendingState({ ...policy, marketing_enabled: false }, [domain]).label).toBe(
    'Waiting for approval',
  );
  expect(sendingState({ ...policy, daily_limit: 30 }, [domain]).label).toBe('Daily limit reached');
});
it('passes on why sending is paused, in words', () => {
  const paused = (suspension_reason: string) =>
    sendingState({ ...policy, state: 'suspended', suspension_reason }, [domain]).reason;
  expect(paused('Purchased list.')).toBe('Purchased list.');
  expect(paused('complaint_threshold')).toBe('Too many recipients reported mail as spam.');
});
const results = {
  recipients: 100,
  pending: 0,
  failed: 0,
  queued: 100,
  sent: 100,
  delivered: 50,
  opened: 25,
  clicked: 5,
};
it('shows the same rates as the campaign list and report', () => {
  const sent = { ...campaign, status: 'sent' };
  expect(campaignResults({ ...sent, results })).toBe('100 sent · 50% opened · 10% clicked');
  expect(campaignResults({ ...sent, results: { ...results, sent: 0 } })).toBe('0 sent');
  expect(campaignResults(sent)).toBe('Open it to see its results');
});
it('does not call a failed campaign the first one that is out', () => {
  const failed = { ...campaign, status: 'sent', results: { ...results, failed: 100, queued: 0 } };
  expect(done(policy, [], none, [failed])).toEqual(['approval']);
});

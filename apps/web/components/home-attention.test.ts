import { describe, expect, it } from 'vitest';
import type { CampaignLine } from '../lib/campaign-root';
import { attention } from './home-attention';

const now = new Date('2026-05-10T10:00:00Z');
const campaign = (extra: object) =>
  ({ id: 'c', name: 'News', status: 'draft', audience: {}, ...extra }) as unknown as CampaignLine;
const domain = (status: string) => ({ id: 'd', name: 'example.com', status, sending: true });
const delivery = {
  status: 'act' as const,
  domains: [{ domain_name: 'example.com', status: 'act', next_steps: ['Clean your list.'] }],
};

describe('what needs someone today', () => {
  it('is empty when there is nothing to do', () => {
    expect(attention({ campaigns: [campaign({})], domains: [domain('verified')] }, now)).toEqual(
      [],
    );
  });
  it('shows a campaign that goes out within a day, not a later one', () => {
    const due = campaign({ status: 'scheduled', scheduled_at: '2026-05-10T18:00:00Z' });
    const later = campaign({ status: 'scheduled', scheduled_at: '2026-05-14T18:00:00Z' });
    expect(attention({ campaigns: [due, later] }, now)).toMatchObject([
      { title: 'News', urgent: false, href: '/broadcasts/c' },
    ]);
  });
  it('sends you to the domain when it is not verified, and to monitoring when it is', () => {
    expect(attention({ campaigns: [], domains: [domain('pending')], delivery }, now)).toMatchObject(
      [{ title: 'example.com is not verified yet', href: '/domains/d' }],
    );
    expect(attention({ campaigns: [], domains: [domain('failed')], delivery }, now)).toMatchObject([
      { title: 'example.com failed its DNS check', href: '/domains/d' },
    ]);
    expect(
      attention({ campaigns: [], domains: [domain('verified')], delivery }, now),
    ).toMatchObject([
      { title: 'Delivery needs action from example.com', detail: 'Clean your list.' },
    ]);
  });
  it('puts what is urgent first', () => {
    const needs = attention(
      { campaigns: [], unread: 3, alerts: { data: [{ message: 'Bounces are high' }] } },
      now,
    );
    expect(needs.map(({ id }) => id)).toEqual(['alerts', 'inboxes']);
  });
});

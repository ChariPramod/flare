import { describe, expect, it } from 'vitest';
import {
  averageRates,
  deviceOf,
  earlierCampaigns,
  linkNames,
  openDevices,
  overTime,
  personEvents,
  ratesOf,
  sinceSending,
  type SentCampaign,
} from './campaign-report-data';

const counts = {
  recipients: 100,
  pending: 0,
  failed: 0,
  queued: 0,
  sent: 100,
  delivered: 90,
  opened: 45,
  clicked: 9,
};
const campaign = (id: string, started_at: string, over: Partial<SentCampaign> = {}) => ({
  id,
  name: id,
  status: 'sent',
  scheduled_at: null,
  created_at: started_at,
  started_at,
  results: counts,
  ...over,
});
const statistics = {
  ...counts,
  skipped: 0,
  canceled: 0,
  bounced: 10,
  complained: 0,
  unsubscribed: 9,
  reasons: [],
  variants: [],
};

describe('rates', () => {
  it('measures opens and clicks against what was delivered', () => {
    expect(ratesOf(statistics)).toEqual({
      delivered: 90,
      opened: 50,
      clicked: 10,
      bounced: 10,
      unsubscribed: 10,
    });
  });
  it('answers zero when nothing was sent', () => {
    expect(ratesOf({ ...statistics, sent: 0, delivered: 0 }).opened).toBe(0);
  });
});

describe('comparison with earlier campaigns', () => {
  const list = [
    campaign('later', '2026-12-05T10:00:00Z'),
    campaign('now', '2026-12-04T10:00:00Z'),
    campaign('one', '2026-12-03T10:00:00Z'),
    campaign('draft', '2026-12-02T10:00:00Z', { status: 'draft', results: null }),
    campaign('empty', '2026-12-02T10:00:00Z', { results: { ...counts, sent: 0 } }),
    campaign('two', '2026-12-01T10:00:00Z', { results: { ...counts, opened: 27 } }),
  ];
  it('takes only campaigns that went out before this one, newest first', () => {
    expect(earlierCampaigns(list, 'now').map(({ id }) => id)).toEqual(['one', 'two']);
    expect(earlierCampaigns(list, 'now', 1).map(({ id }) => id)).toEqual(['one']);
    expect(earlierCampaigns(list, 'unknown')).toEqual([]);
  });
  it('gives every campaign the same weight', () => {
    const averages = averageRates(earlierCampaigns(list, 'now'), new Map([['one', 9]]));
    expect(averages.opened).toBeCloseTo(40);
    expect(averages.bounced).toBeCloseTo(10);
    expect(averages.unsubscribed).toBeCloseTo(5);
  });
  it('has no averages without earlier campaigns or unsubscribe numbers', () => {
    expect(averageRates([])).toEqual({});
    expect(averageRates(earlierCampaigns(list, 'now'))).not.toHaveProperty('unsubscribed');
  });
});

describe('devices', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148';
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';
  it.each([
    [iphone, 'phone'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari/537.36', 'phone'],
    ['Mozilla/5.0 (Linux; Android 14; SM-X710) Safari/537.36', 'tablet'],
    ['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) Mobile/15E148', 'tablet'],
    [windows, 'computer'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'computer'],
    [
      'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)',
      'unknown',
    ],
    ['Mozilla/5.0', 'unknown'],
    ['', 'unknown'],
  ])('reads %s as %s', (userAgent, device) => {
    expect(deviceOf(userAgent)).toBe(device);
  });
  it('counts each person of this campaign once and leaves out automated opens', () => {
    const open = (email_id: string, userAgent: string, over = {}) => ({
      data: { broadcast_id: 'c', email_id, open: { userAgent }, ...over },
    });
    const events = [
      open('a', 'Mozilla/5.0'),
      open('a', iphone),
      open('a', windows),
      open('b', windows),
      open('d', windows, { automated: true }),
      open('e', windows, { broadcast_id: 'other' }),
      {},
    ];
    expect(openDevices(events, 'c')).toEqual({
      people: 2,
      phone: 1,
      computer: 1,
      tablet: 0,
      unknown: 0,
    });
  });
});

describe('activity over time', () => {
  const moment = (at: string, opened: number, clicked: number) => ({
    at,
    delivered: 0,
    opened,
    clicked,
    unsubscribed: 0,
  });
  const activity = {
    unit: 'hour' as const,
    data: [moment('2026-12-01T10:00:00Z', 5, 1), moment('2026-12-01T12:00:00Z', 3, 2)],
  };
  it('fills the hours in which nothing happened', () => {
    expect(overTime(activity).values('opened')).toEqual([5, 0, 3]);
  });
  it('adds up from zero at the moment of sending', () => {
    const { labels, opened, clicked } = sinceSending(activity);
    expect(labels).toHaveLength(4);
    expect(opened).toEqual([0, 5, 5, 8]);
    expect(clicked).toEqual([0, 1, 1, 3]);
  });
  it('stays empty before anything happened', () => {
    expect(sinceSending({ unit: null, data: [] })).toMatchObject({ labels: [], opened: [] });
  });
});

describe('link names', () => {
  const link = (url: string) => ({ id: url, url, clicks: 1, unique_clicks: 1 });
  it('shows only the path when every link is on one site', () => {
    expect(linkNames([link('https://a.test/x?y=1'), link('https://a.test/')])).toEqual({
      host: 'a.test',
      names: ['/x?y=1', '/'],
    });
  });
  it('keeps the site when there are several, and the full address when names would clash', () => {
    expect(linkNames([link('https://a.test/x'), link('https://b.test/x')]).names).toEqual([
      'a.test/x',
      'b.test/x',
    ]);
    expect(linkNames([link('https://a.test/x'), link('http://a.test/x')])).toEqual({
      host: '',
      names: ['https://a.test/x', 'http://a.test/x'],
    });
    expect(linkNames([link('not a link')]).names).toEqual(['not a link']);
  });
});

describe('the story of one email', () => {
  it('keeps what matters to a person and names the second open', () => {
    const at = '2026-12-01T10:00:00Z';
    const events = personEvents(
      [
        { at, type: 'smtp.step', summary: 'ehlo' },
        { at, type: 'email.sent', summary: 'Handed over' },
        { at, type: 'email.opened', data: { open: { userAgent: 'iPhone' } } },
        { at, type: 'email.clicked', data: { click: { link: 'https://a.test/x' } } },
        { at, type: 'email.opened', data: { automated: true } },
        { at, type: 'email.bounced', summary: '550 No such user' },
      ],
      'news@a.test',
    );
    expect(events.map(({ name, detail }) => [name, detail])).toEqual([
      ['Sent', 'From news@a.test'],
      ['Opened', 'On a phone'],
      ['Clicked', 'https://a.test/x'],
      ['Opened again', 'By a mail app, not by the person'],
      ['Bounced', '550 No such user'],
    ]);
  });
});

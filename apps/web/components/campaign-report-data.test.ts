import { describe, expect, it } from 'vitest';
import {
  deviceOf,
  deviceSlices,
  linkNames,
  overTime,
  personEvents,
  ratesOf,
  sinceSending,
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
  it('names the devices in plain words and leaves out empty ones', () => {
    expect(
      deviceSlices([
        { device: 'desktop', opened: 20, clicked: 11 },
        { device: 'mobile', opened: 16, clicked: 0 },
        { device: 'tablet', opened: 0, clicked: 0 },
      ]).map(({ name, value }) => [name, value]),
    ).toEqual([
      ['Phone', 16],
      ['Computer', 20],
    ]);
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

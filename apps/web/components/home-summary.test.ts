import { describe, expect, it } from 'vitest';
import {
  goesOut,
  greeting,
  lastCampaignSentence,
  lastSent,
  recentActivity,
  recentCampaigns,
  volumeTiles,
  type Campaign,
  type DayVolume,
} from './home-summary';

const now = new Date(2026, 11, 22, 15, 0);
const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).toISOString();
const results = {
  recipients: 100,
  pending: 0,
  failed: 0,
  queued: 0,
  sent: 100,
  delivered: 98,
  opened: 40,
  clicked: 10,
};
const campaign = (id: string, over: Partial<Campaign> = {}): Campaign => ({
  id,
  name: id,
  status: 'sent',
  scheduled_at: null,
  created_at: at(1),
  started_at: at(22),
  variants: [],
  results,
  ...over,
});

describe('goesOut', () => {
  it.each([
    [0, 'Goes out any moment now'],
    [1, 'Goes out in 1 minute'],
    [45, 'Goes out in 45 minutes'],
    [60, 'Goes out in 1 hour'],
    [420, 'Goes out in 7 hours'],
    [2880, 'Goes out in 2 days'],
  ])('in %s minutes says %s', (minutes, text) => {
    expect(goesOut(new Date(now.getTime() + minutes * 60000).toISOString(), now)).toBe(text);
  });
});

describe('greeting', () => {
  it.each([
    [2, 'evening'],
    [9, 'morning'],
    [12, 'afternoon'],
    [18, 'evening'],
  ])('at %s says good %s', (hour, part) => {
    expect(greeting('Maya Okafor', new Date(2026, 11, 22, hour))).toBe(`Good ${part}, Maya`);
  });
  it('works without a name', () => {
    expect(greeting('  ', now)).toBe('Good afternoon');
  });
});

describe('the sentence about the last campaign', () => {
  it('says when it went out and how many opened it', () => {
    expect(lastCampaignSentence(campaign('News'), now)).toBe(
      'News went out this morning. 40 people have opened it so far.',
    );
    expect(
      lastCampaignSentence(
        campaign('News', { started_at: at(21), results: { ...results, opened: 1 } }),
        now,
      ),
    ).toBe('News went out yesterday. 1 person has opened it so far.');
    expect(
      lastCampaignSentence(campaign('News', { results: { ...results, opened: 0 } }), now),
    ).toContain('Nobody has opened it yet.');
  });
  it('covers a campaign on its way, a paused one and none at all', () => {
    const sending = campaign('News', { status: 'queued', results: { ...results, sent: 30 } });
    expect(lastCampaignSentence(sending, now)).toBe(
      'News is going out now. 30 of 100 sent so far.',
    );
    expect(lastCampaignSentence({ ...sending, status: 'waiting' }, now)).toContain(
      'is waiting to go on',
    );
    expect(lastCampaignSentence(undefined, now)).toContain('Nothing has been sent yet');
  });
  it('shortens a very long name', () => {
    expect(lastCampaignSentence(campaign('x'.repeat(200)), now).length).toBeLessThan(140);
  });
});

describe('campaign lists', () => {
  const failed = campaign('failed', { results: { ...results, failed: 100, queued: 0, sent: 0 } });
  const old = campaign('old', { started_at: at(3) });
  const soon = campaign('soon', { status: 'scheduled', scheduled_at: at(23) });
  const held = campaign('held', { status: 'waiting', started_at: null });
  it('picks the newest campaign that really went out', () => {
    expect(lastSent([held, failed, campaign('new'), old])?.id).toBe('new');
    expect(lastSent([held, failed])).toBeUndefined();
  });
  it('starts with what goes out next and leaves out the one shown above', () => {
    expect(recentCampaigns([soon], [failed, old, held], old).map(({ id }) => id)).toEqual([
      'soon',
      'failed',
      'held',
    ]);
  });
});

describe('volume tiles', () => {
  const row = (period: string, sent: number) =>
    ({ period, sent, bounced: 1, unique_opened: sent / 2, unique_clicked: 1 }) as DayVolume;
  it('compares the period with the one before it', () => {
    const [sent, delivered] = volumeTiles([row('2026-12-15', 50), row('2026-12-22', 100)], now, 7);
    expect(sent).toMatchObject({ value: 100, change: 100, note: 'in the last 7 days' });
    expect(sent!.values).toEqual([0, 0, 0, 0, 0, 0, 100]);
    expect(delivered).toMatchObject({ value: 99, note: '99% of sent' });
  });
  it('has no change without an earlier period and says when nothing was sent', () => {
    const tiles = volumeTiles([], now, 7);
    expect(tiles[0]).not.toHaveProperty('change');
    expect(tiles[2]!.note).toBe('Nothing sent yet');
  });
});

describe('activity', () => {
  it('joins what people did with what happened to the emails', () => {
    const entry = (
      id: string,
      action: string,
      resource_id: string,
      created_at: string,
      name: string,
    ) => ({ id, action, resource_id, created_at, resource: { name } });
    const audit = [
      entry('1', 'broadcast.created', 'c', at(22, 9), 'News'),
      entry('2', 'api_key.created', 'k', at(21, 9), 'Server'),
      entry('3', 'api_key.created', 'j', at(21, 9), 'Server'),
    ];
    const bounce = (id: string, to: string, hour: number) => ({
      id,
      type: 'email.bounced',
      created_at: at(22, hour),
      data: { to: [to] },
    });
    const mail = [
      bounce('4', 'a@a.test', 12),
      bounce('5', 'b@a.test', 11),
      { id: '6', type: 'broadcast.sent', created_at: at(22, 10), data: { id: 'c', name: 'News' } },
    ];
    const groups = recentActivity(audit, mail, now, 8);
    expect(groups.map(({ label }) => label)).toEqual(['Today', 'Yesterday']);
    expect(
      groups[0]!.items.map(({ text, detail, times, href }) => [text, detail, times, href]),
    ).toEqual([
      ['Email bounced', undefined, 2, '/emails?reached=bounced'],
      ['Campaign sent', 'News', 1, '/broadcasts/c'],
      ['Campaign created', 'News', 1, '/broadcasts/c'],
    ]);
    expect(groups[1]!.items).toHaveLength(1);
    const gone = recentActivity(
      [entry('7', 'broadcast.deleted', 'c', at(22, 9), 'News')],
      [],
      now,
      8,
    );
    expect(gone[0]!.items[0]).toMatchObject({ detail: 'News', href: undefined });
    const saved = [entry('8', 'template.campaign_version_created', 't', at(22, 9), 'News')];
    expect(recentActivity(saved, [], now, 8)[0]!.items[0]).toMatchObject({
      text: 'Campaign email saved',
      href: undefined,
    });
    expect(recentActivity(audit, mail, now, 1).flatMap(({ items }) => items)).toHaveLength(1);
  });
});

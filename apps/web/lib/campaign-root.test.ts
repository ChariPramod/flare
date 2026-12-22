import { describe, expect, it, vi } from 'vitest';
import {
  authorOf,
  averagesOf,
  bulkTakes,
  readChecks,
  runCampaignBulk,
  waitingText,
  withRoot,
  type RootLine,
} from './campaign-root';

const line = (id: string, over: Partial<RootLine> = {}): RootLine => ({
  id,
  name: id,
  subject: `About ${id}`,
  status: 'sent',
  created_at: '2026-12-01T10:00:00Z',
  scheduled_at: null,
  sent_at: null,
  audience: { segment: { id: 's', name: 'Newsletter' } },
  waiting: null,
  created_by: { id: 'u', name: 'Awa', type: 'person' },
  ...over,
});

describe('waitingText', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const moment = () => 'tomorrow at 08:00';
  it('says why and when it goes on', () => {
    const text = waitingText(
      { reason: 'limit', message: 'Limit reached.', retry_at: '2026-12-02T08:00:00Z' },
      moment,
      now,
    );
    expect(text.title).toBe('Waiting: the sending limit is reached');
    expect(text.next).toBe('It goes on by itself tomorrow at 08:00.');
  });
  it('does not promise a time it does not know', () => {
    const waiting = { reason: 'approval' as const, message: 'Not approved.' };
    expect(waitingText({ ...waiting, retry_at: null }, moment, now).next).toBe('');
    expect(waitingText({ ...waiting, retry_at: '2026-12-01T09:59:00Z' }, moment, now).next).toBe(
      'We try again in a moment.',
    );
  });
});

describe('withRoot', () => {
  it('adds what the first list does not know, and older campaigns after it', () => {
    const rows = withRoot(
      [
        { id: 'a', status: 'sent' },
        { id: 'new', status: 'draft' },
      ],
      [line('a'), line('old', { status: 'waiting' }), line('old', { status: 'waiting' })],
      ({ id }, status) => ({ id, status }),
    );
    expect(rows.map(({ id, status }) => [id, status])).toEqual([
      ['a', 'sent'],
      ['new', 'draft'],
      ['old', 'sending'],
    ]);
    expect(rows[0]).toMatchObject({ subject: 'About a', author: { name: 'Awa' } });
    expect(rows[1]).toEqual({ id: 'new', status: 'draft' });
  });
  it('names an author who is gone', () => {
    expect(authorOf({ id: 'u', name: null, type: 'person' })?.name).toBe('Someone who left');
    expect(authorOf({ id: 'k', name: null, type: 'api_key' })?.name).toBe('An API key');
    expect(authorOf(null)).toBeUndefined();
  });
});

it('reads the checks only from a refusal', () => {
  const checks = [
    { id: 'a', severity: 'high', title: 'Nobody gets this broadcast.', fix: 'Set `x`.' },
    { id: 'b', severity: 'low', title: 'Small', fix: '' },
  ];
  expect(readChecks({ name: 'campaign_not_ready', checks })).toEqual([
    { id: 'a', severity: 'high', title: 'Nobody gets this campaign.', fix: 'Set x.' },
  ]);
  expect(readChecks({ name: 'validation_error', checks })).toEqual([]);
  expect(readChecks({ name: 'campaign_not_ready' })).toEqual([]);
});

describe('bulk', () => {
  it('knows which campaigns an action is for', () => {
    expect(bulkTakes('duplicate', 'sent')).toBe(true);
    expect(bulkTakes('delete', 'draft')).toBe(true);
    expect(bulkTakes('delete', 'sent')).toBe(false);
    expect(bulkTakes('cancel', 'scheduled')).toBe(true);
    expect(bulkTakes('cancel', 'draft')).toBe(false);
  });
  it('works in steps of 100 and reports what failed', async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `c${index}`);
    const call = vi.fn(async (_path: string, _method: string, body: unknown) => ({
      data: (body as { ids: string[] }).ids.map((id) =>
        id === 'c3' ? { id, error: { message: 'Not a draft.' } } : { id, deleted: true },
      ),
    }));
    expect(await runCampaignBulk('delete', ids, call as never)).toEqual({
      done: 149,
      errors: ['Not a draft.'],
    });
    expect(call).toHaveBeenCalledTimes(2);
  });
});

it('gives averages in percent, and none without an earlier campaign', () => {
  const rate = (average: number | null) => ({ value: 0.5, average, difference: 0 });
  const comparison = {
    compared_with: 2,
    delivery_rate: rate(0.9),
    open_rate: rate(0.4),
    click_rate: rate(0),
    bounce_rate: rate(null),
    unsubscribe_rate: rate(0.01),
  };
  expect(averagesOf(comparison)).toMatchObject({ opened: 40, clicked: 0, bounced: undefined });
  expect(averagesOf({ ...comparison, compared_with: 0 })).toEqual({});
  expect(averagesOf()).toEqual({});
});

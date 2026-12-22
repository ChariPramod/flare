import { describe, expect, it, vi } from 'vitest';
import {
  authorName,
  averagesOf,
  bulkTakes,
  canPass,
  readChecks,
  runCampaignBulk,
  waitingText,
} from './campaign-root';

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

it('names an author who is gone', () => {
  expect(authorName({ id: 'u', name: 'Awa', type: 'person' })).toBe('Awa');
  expect(authorName({ id: 'u', name: null, type: 'person' })).toBe('Someone who left');
  expect(authorName({ id: 'k', name: null, type: 'api_key' })).toBe('An API key');
});

it('reads the checks only from a refusal', () => {
  const checks = [
    { id: 'a', severity: 'high', title: 'Nobody gets this broadcast.', fix: 'Set `x`.' },
    { id: 'b', severity: 'low', title: 'Small', fix: '' },
  ];
  expect(readChecks(409, { name: 'campaign_not_ready', checks })).toEqual([
    { id: 'a', severity: 'high', title: 'Nobody gets this campaign.', fix: 'Set x.' },
  ]);
  expect(readChecks(409, { name: 'validation_error', checks })).toEqual([]);
  expect(readChecks(409, { name: 'campaign_not_ready' })).toEqual([]);
});
it('offers to go on only when the server would let the campaign pass', () => {
  const check = (id: string) => ({ id, severity: 'high', title: '', fix: '' });
  expect(canPass([])).toBe(true);
  expect(canPass([check('empty_audience'), check('marketing_not_approved')])).toBe(true);
  expect(canPass([check('empty_audience'), check('unverified_domain')])).toBe(false);
  const refused = readChecks(403, { message: 'This broadcast has no verified domain.' });
  expect(refused[0]).toMatchObject({ title: 'This campaign has no verified domain.', fix: '' });
  expect(canPass(refused)).toBe(false);
});

describe('bulk', () => {
  it('knows which campaigns an action is for', () => {
    expect(bulkTakes('duplicate', 'sent')).toBe(true);
    expect(bulkTakes('delete', 'draft')).toBe(true);
    expect(bulkTakes('delete', 'sent')).toBe(false);
    for (const status of ['scheduled', 'queued', 'waiting'])
      expect(bulkTakes('cancel', status)).toBe(true);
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

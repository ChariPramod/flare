import { describe, expect, it } from 'vitest';
import { deliveryLabel, statusStory } from './email-status';

const now = Date.parse('2026-12-22T10:00:00Z');
const later = '2026-12-22T10:05:00Z';
const earlier = '2026-12-22T09:55:00Z';
const story = (status: string, recipient: string, next_attempt_at: string, attempts = 1) =>
  statusStory(
    {
      status,
      next_attempt_at,
      recipients: [{ status: recipient }],
      attempts: Array.from({ length: attempts }, () => ({})),
    },
    now,
  );

describe('the words for where an email is', () => {
  it('names each status the way the API does', () => {
    expect(['queued', 'sent', 'delivered', 'held', 'delivery_delayed'].map(deliveryLabel)).toEqual([
      'Queued',
      'Sent',
      'Delivered',
      'On hold',
      'Delivery delayed',
    ]);
  });
  it('says that a sent email left, and never promises another try', () => {
    const sent = story('sent', 'sent', later)!;
    expect(sent.title).toBe('Sent, waiting for confirmation');
    expect(sent.text).toContain('left Flare');
    expect(sent.next).toBeUndefined();
  });
  it('gives the time of the next try only when Flare tries again', () => {
    expect(story('queued', 'queued', later)).toMatchObject({
      title: 'Waiting to try again',
      next: later,
    });
    expect(story('queued', 'queued', earlier, 0)).toEqual({
      title: 'Queued',
      text: 'Flare has this email and sends it in a moment.',
      next: undefined,
    });
    expect(story('delivery_delayed', 'queued', later)!.next).toBe(later);
    expect(story('delivery_delayed', 'delivery_delayed', later)!.next).toBeUndefined();
  });
  it('stays quiet when the timeline already says what went wrong', () => {
    for (const status of ['bounced', 'failed', 'suppressed', 'complained', 'canceled', 'held'])
      expect(story(status, status, later)).toBeUndefined();
  });
});

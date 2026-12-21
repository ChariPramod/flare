import { expect, it } from 'vitest';
import {
  exchangeResult,
  explain,
  timelineItems,
  type SmtpExchange,
  type TimelineEntry,
} from './email-timeline';

const entry = (
  type: string,
  data: Record<string, unknown> = {},
  summary = type,
): TimelineEntry => ({
  at: '2026-12-20T10:00:00Z',
  type,
  summary,
  data,
});
const step = (name: string, code: number | null, host = 'mx.example.org', ms = 10) =>
  entry('smtp.step', {
    step: name,
    code,
    reply: 'ok',
    ms,
    destination: 'example.org',
    host,
    ip: '192.0.2.1',
    tls: 'TLSv1.3',
  });

it('groups the steps of one conversation and keeps parallel and repeated ones apart', () => {
  const items = timelineItems([
    entry('email.queued'),
    entry('attempt.started'),
    step('connect', null),
    step('connect', null, 'mx.other.org'),
    step('message', 451),
    step('message', 250, 'mx.other.org'),
    entry('attempt.finished'),
    entry('attempt.started'),
    step('connect', null),
    step('message', 250),
    entry('email.delivered'),
  ]);
  const exchanges = items.filter((item): item is SmtpExchange => 'steps' in item);
  expect(items).toHaveLength(8);
  expect(exchanges.map((item) => [item.server, item.steps.length, item.duration])).toEqual([
    ['mx.example.org', 2, 20],
    ['mx.other.org', 2, 20],
    ['mx.example.org', 2, 20],
  ]);
  expect(exchanges.map((item) => exchangeResult(item).ok)).toEqual([false, true, true]);
});

it('says when a server took the email for some recipients only', () => {
  const [exchange] = timelineItems([
    step('rcpt_to', 250),
    step('rcpt_to', 550),
    step('message', 250),
  ]);
  expect(exchangeResult(exchange as SmtpExchange)).toEqual({
    ok: true,
    title: 'mx.example.org accepted the email but refused 1 recipient',
  });
});

it('explains a failure from the reply of the server', () => {
  const bounce = explain(entry('email.bounced', { bounce: { message: '550 5.1.1 unknown user' } }));
  expect(bounce?.meaning).toBe('The mailbox does not exist.');
  const delay = explain(entry('email.delivery_delayed', { delay: { message: '4.2.2 full' } }));
  expect(delay).toEqual({
    meaning: 'The mailbox is full.',
    next: 'Nothing to do. Flare tries again on its own.',
  });
  expect(explain(entry('email.bounced', {}, 'Bounced: go away'))?.meaning).toBe(
    'The receiving server refused the email.',
  );
  expect(explain(entry('email.failed', { ambiguous: true }))?.next).toMatch(/before you send/);
  expect(explain(entry('email.held', { reason: 'domain_unverified' }))?.href).toBe('/domains');
  expect(explain(entry('email.suppressed'))?.href).toBe('/suppressions');
  expect(explain(entry('email.delivered'))).toBeUndefined();
});

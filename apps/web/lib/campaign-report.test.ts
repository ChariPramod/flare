import { expect, it } from 'vitest';
import {
  basicCounts,
  campaignStatus,
  newAbTest,
  percent,
  readAbTest,
  saveAbTest,
  versionNames,
  versionVariables,
  testGroups,
  withoutGaps,
} from './campaign-report';

const results = {
  recipients: 3,
  pending: 0,
  failed: 0,
  queued: 3,
  sent: 3,
  delivered: 0,
  opened: 0,
  clicked: 0,
};
it('names every state in plain words', () => {
  expect(campaignStatus({ status: 'canceled' }).label).toBe('Cancelled');
  expect(campaignStatus({ status: 'sent', results }).label).toBe('Sent');
  expect(campaignStatus({ status: 'sent', results: { ...results, failed: 1 } }).label).toBe('Sent');
  expect(
    campaignStatus({ status: 'sent', results: { ...results, failed: 3, queued: 0 } }).label,
  ).toBe('Failed');
  expect(campaignStatus({ status: 'sending', error: 'Daily limit reached' }).label).toBe('Waiting');
  expect(campaignStatus({ status: 'scheduled', error: 'Not approved' }).label).toBe('Waiting');
  expect(campaignStatus({ status: 'sending', error: null }).label).toBe('Sending');
});
it('writes rates that never exceed the whole', () => {
  expect(percent(1, 0)).toBe('—');
  expect(percent(1, 3)).toBe('33%');
  expect(percent(1, 80)).toBe(`${(1.3).toLocaleString()}%`);
  expect(percent(5, 4)).toBe('100%');
});
it('reads what the API knows without the Rust server', () => {
  expect(
    basicCounts({
      recipients: [
        { status: 'queued', count: 4 },
        { status: 'skipped', count: 1 },
      ],
      messages: [
        { status: 'sent', count: 3 },
        { status: 'failed', count: 1 },
      ],
      events: [
        { type: 'opened', count: 2 },
        { type: 'bounced', count: 1 },
      ],
    }),
  ).toMatchObject({
    recipients: 5,
    sent: 3,
    delivered: 2,
    bounced: 1,
    skipped: 1,
    opened: 2,
    clicked: 0,
  });
});
it('fills quiet periods between activity', () => {
  const moment = { delivered: 1, opened: 0, clicked: 0, unsubscribed: 0 };
  const rows = withoutGaps('hour', [
    { at: '2026-12-01T10:00:00Z', ...moment },
    { at: '2026-12-01T13:00:00Z', ...moment },
  ]);
  expect(rows.map((row) => row.delivered)).toEqual([1, 0, 0, 1]);
  expect(withoutGaps('hour', [])).toEqual([]);
});
const untouched = { subject: 'First', subjectChanged: false, bodyChanged: false };
it('saves a new A/B test and reads it back', () => {
  const test = { ...newAbTest, others: [{ subject: 'Second', html: '<p>x</p>', text: 'x' }] };
  const saved = saveAbTest(test, untouched);
  expect(saved).toEqual({
    variants: [
      { name: 'A', subject: 'First' },
      { name: 'B', subject: 'Second', html: '<p>x</p>', text: 'x' },
    ],
    test_percent: 20,
    winner_metric: 'open',
    decide_after_seconds: 14400,
  });
  expect(saveAbTest(readAbTest(saved), untouched)).toEqual(saved);
  expect(saveAbTest(undefined, untouched)).toEqual({ variants: [] });
  expect(readAbTest({ variants: [] })).toBeUndefined();
});
it('keeps names, weights and missing settings of a test made with the API', () => {
  const saved = {
    variants: [
      { name: 'Red', subject: 'Red subject', html: '<p>red</p>', weight: 3 },
      { name: 'Blue', subject: 'Blue subject', weight: 1 },
    ],
    test_percent: null,
    winner_metric: null,
    decide_after_seconds: null,
  };
  const test = readAbTest(saved)!;
  expect(saveAbTest(test, { ...untouched, subject: 'Main' })).toEqual(saved);
  expect(
    saveAbTest(test, { subject: 'New', subjectChanged: true, bodyChanged: true }).variants![0],
  ).toEqual({ name: 'Red', subject: 'New', weight: 3 });
  expect(versionNames({ ...test, others: [...test.others, { subject: 'x' }] })).toEqual([
    'Red',
    'Blue',
    'A',
  ]);
});
it('counts the names used in every version for the fallbacks', () => {
  const fallbacks: Record<string, string> = { city: 'your city', plan: 'free', team: 'your team' };
  const render = (_design: object, subject: string) => ({
    variables: Object.fromEntries(
      Object.entries(fallbacks).filter(([name]) => subject.includes(`{{${name}}}`)),
    ),
  });
  const main = { subject: 'Hello', design: {}, variables: { first_name: 'there' } };
  const variants = [
    { name: 'A', subject: 'Hello' },
    { name: 'B', subject: 'News from {{city}}' },
    { name: 'C', subject: 'Hi', html: '<p>{{plan}} {{color}}</p>' },
  ];
  const reopened = readAbTest({ variants }, { color: 'blue', plan: 'basic', unused: 'x' })!;
  expect(versionVariables(reopened, main, render)).toEqual({
    first_name: 'there',
    city: 'your city',
    plan: 'basic',
    color: 'blue',
  });
});
it('explains how a small audience is split', () => {
  expect(testGroups(100, 20, 2)).toEqual({ tested: 20, each: 10, rest: 80 });
  expect(testGroups(3, 20, 2)).toEqual({ tested: 1, each: 0, rest: 2 });
});

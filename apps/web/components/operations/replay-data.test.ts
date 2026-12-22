import { expect, it } from 'vitest';
import { canReplay, fillBody, inAddress, lengthOf, logIn, readChanges } from './replay-data';

const stored = {
  to: ['ada@example.org'],
  html: '[NOT STORED: 12 characters]',
  attachments: [
    { filename: 'a.txt', content: '[NOT STORED: 4 characters]' },
    { filename: 'b.txt', path: 'https://example.org/b' },
  ],
};

it('offers a replay only for failures the API can repeat', () => {
  expect(canReplay({ endpoint: '/emails', status: 422 })).toBe(true);
  expect(canReplay({ endpoint: '/emails', status: 200 })).toBe(false);
  expect(canReplay({ endpoint: '/v1/emails', status: 500 })).toBe(false);
  expect(canReplay({ endpoint: '/logs/abc', status: 404 })).toBe(false);
});

it('sends only the fields that changed, with whole lists', () => {
  expect(fillBody(stored, { html: '<p>Hi</p>' })).toEqual({ html: '<p>Hi</p>' });
  expect(fillBody(stored, { 'attachments.0.content': 'aGk=' })).toEqual({
    attachments: [{ filename: 'a.txt', content: 'aGk=' }, stored.attachments[1]],
  });
  expect(stored.attachments[0]!.content).toBe('[NOT STORED: 4 characters]');
});

it('takes a whole body as JSON or as text', () => {
  expect(fillBody('[TRUNCATED]', { body: '{"a":1}' })).toEqual({ a: 1 });
  expect(fillBody('[TRUNCATED]', { body: 'plain' })).toBe('plain');
});

it('knows what a form cannot supply', () => {
  expect(inAddress('path')).toBe(true);
  expect(inAddress('query.token')).toBe(true);
  expect(inAddress('query_text')).toBe(false);
});

it('reads the marker, the extra fields and the log in an answer', () => {
  expect(lengthOf('[NOT STORED: 12 characters]')).toBe(12);
  expect(lengthOf('[REDACTED]')).toBeUndefined();
  expect(readChanges('')).toEqual({});
  expect(readChanges('{"subject":"Hi"}')).toEqual({ subject: 'Hi' });
  expect(readChanges('[1]')).toBeNull();
  expect(readChanges('{')).toBeNull();
  expect(logIn('see log `28f7ee3b-8ba4-40ed-a8e0-538c01c00818`.')).toBe(
    '28f7ee3b-8ba4-40ed-a8e0-538c01c00818',
  );
});

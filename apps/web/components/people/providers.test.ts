import { expect, it } from 'vitest';
import { credentialsOf, needsOf } from './providers';

it('builds the form of a provider from the catalogue', () => {
  const fields = credentialsOf('sms', {
    id: 'plivo',
    name: 'Plivo',
    credentials: ['accountSid', 'token', 'from'],
  });
  expect(fields.map(({ name, label, kind }) => [name, label, kind])).toEqual([
    ['accountSid', 'Auth ID', 'text'],
    ['token', 'Auth token', 'secret'],
    ['from', 'Sender', 'text'],
  ]);
});
it('keeps a credential it does not know secret and still says what is needed', () => {
  const provider = { id: 'new', name: 'New one', credentials: ['apiSecret'] };
  expect(credentialsOf('push', provider)).toEqual([
    { name: 'apiSecret', label: 'Api secret', kind: 'secret' },
  ]);
  expect(needsOf(provider)).toBe('New one needs apiSecret.');
});
it('marks what may stay empty', () => {
  const fields = credentialsOf('push', {
    id: 'apns',
    name: 'Apple Push',
    credentials: ['keyId'],
    optional: ['sandbox'],
  });
  expect(fields.map(({ name, kind, optional }) => [name, kind, optional])).toEqual([
    ['keyId', 'text', undefined],
    ['sandbox', 'switch', true],
  ]);
});
it('asks nothing for the inbox and an address for email', () => {
  expect(credentialsOf('in_app', { id: 'flare', name: 'Flare Inbox' })).toEqual([]);
  expect(credentialsOf('email', { id: 'smtp', name: 'Email' })).toMatchObject([{ name: 'from' }]);
});

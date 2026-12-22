import { expect, it } from 'vitest';
import { draftOf, hasCustomCondition, integrationChange } from './integration-draft';
import type { Integration } from './providers';

const twilio: Integration = {
  id: '1',
  identifier: 'twilio',
  name: 'Twilio',
  provider: 'twilio',
  channel: 'sms',
  active: true,
  is_primary: true,
  priority: 0,
  conditions: { '==': [{ var: 'subscriber.locale' }, 'fr_FR'] },
  credentials: ['accountSid', 'token', 'from'],
  created_at: '2026-12-22T08:00:00Z',
};

it('sends only what changed', () => {
  const draft = draftOf(twilio);
  expect(integrationChange(twilio, draft)).toEqual({});
  expect(
    integrationChange(twilio, {
      ...draft,
      name: ' Twilio France ',
      priority: 3,
      credentials: { token: ' new-token ', from: '', accountSid: null, keyId: undefined },
    }),
  ).toEqual({
    name: 'Twilio France',
    priority: 3,
    credentials: { token: 'new-token', accountSid: null },
  });
});
it('gives up the first place with an integration that is turned off', () => {
  expect(integrationChange(twilio, { ...draftOf(twilio), active: false })).toEqual({
    active: false,
    primary: false,
  });
});
it('clears a condition it can read and keeps one it can not', () => {
  expect(integrationChange(twilio, { ...draftOf(twilio), rules: null })).toEqual({
    condition: null,
  });
  const custom = { ...twilio, conditions: { '>': [{ '+': [1, 2] }, 2] } };
  expect(hasCustomCondition(custom)).toBe(true);
  expect(hasCustomCondition(twilio)).toBe(false);
  expect(integrationChange(custom, draftOf(custom))).toEqual({});
});

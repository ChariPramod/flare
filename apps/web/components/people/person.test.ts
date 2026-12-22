import { expect, it } from 'vitest';
import { contextText, personChange, readObject, turnedOff, type Person } from './person';

const ada: Person = {
  id: '1',
  subscriber_id: 'ada',
  first_name: 'Ada',
  last_name: null,
  email: 'ada@example.test',
  phone: '+22501020304',
  avatar: null,
  locale: 'fr_FR',
  timezone: 'UTC',
  data: { plan: 'pro', seats: 3, address: { city: 'Abidjan' } },
  preferences: { global: { email: false, sms: true } },
  created_at: '2026-12-22T08:00:00Z',
};
const same = {
  first_name: 'Ada',
  last_name: '',
  email: 'ada@example.test',
  phone: '+22501020304',
  locale: 'fr_FR',
  timezone: 'UTC',
};

it('sends only the fields that changed and clears the empty ones', () => {
  expect(personChange(ada, same, ada.data)).toEqual({});
  expect(
    personChange(ada, { ...same, last_name: ' Koné ', phone: '' }, structuredClone(ada.data)),
  ).toEqual({ last_name: 'Koné', phone: null });
});
it('names only the custom data that changed, and removes what is gone', () => {
  expect(
    personChange(ada, same, { plan: 'team', seats: 3, address: { city: 'Abidjan' }, vip: true }),
  ).toEqual({ data: { plan: 'team', vip: true } });
  expect(personChange(ada, same, { plan: 'pro', address: { city: 'Dakar' } })).toEqual({
    data: { address: { city: 'Dakar' }, seats: null },
  });
  expect(personChange(ada, same, {})).toEqual({ data: null });
  expect(personChange({ ...ada, data: {} }, same, {})).toEqual({});
});
it('reads custom data only when it is an object', () => {
  expect(readObject('  ')).toEqual({});
  expect(readObject('{"plan": "pro"}')).toEqual({ plan: 'pro' });
  expect(readObject('[1]')).toBeNull();
  expect(readObject('{plan}')).toBeNull();
});
it('says what someone turned off and which context they joined with', () => {
  expect(turnedOff(ada)).toEqual(['email']);
  expect(turnedOff({ ...ada, preferences: {} })).toEqual([]);
  expect(contextText({ project: 'apollo', region: 'eu' })).toBe('project = apollo, region = eu');
});

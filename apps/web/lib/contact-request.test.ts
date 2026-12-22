import { expect, it } from 'vitest';
import { addContactCall, updateContactCall } from './contact-request';

const fields = [
  { name: 'city', type: 'string', fallback: 'Abidjan' },
  { name: 'seats', type: 'number' },
];

it('adds a contact with a value for every field, on the list and topic in view', () => {
  expect(addContactCall(fields, { list_id: 'l1', topic_id: 't1' })).toEqual({
    method: 'POST',
    path: '/contacts',
    body: {
      email: 'ada@example.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      properties: { city: 'Abidjan', seats: 42 },
      segments: [{ id: 'l1' }],
      topics: [{ id: 't1', subscription: 'opt_in' }],
    },
  });
  expect(addContactCall([]).body).not.toHaveProperty('properties');
});
it('updates a contact with the values it has and never touches the opt-out', () => {
  const contact = { email: 'a+b@example.com', first_name: 'Awa', properties: { city: 'Bouaké' } };
  const call = updateContactCall(contact, fields);
  expect(call.path).toBe('/contacts/a%2Bb%40example.com');
  expect(call.body).toEqual({ first_name: 'Awa', properties: { city: 'Bouaké', seats: 42 } });
});

import type { ApiCall } from './request-code';

type Field = { name: string; type: string; fallback?: unknown };
type Known = {
  email: string;
  first_name?: string | null;
  properties: Record<string, unknown>;
};

const samples: Record<string, unknown> = {
  string: 'text',
  number: 42,
  boolean: true,
  date: '2026-01-31',
};
const isSet = (value: unknown) => value !== null && value !== undefined && value !== '';

export const sampleOf = ({ type, fallback }: Omit<Field, 'name'>) =>
  isSet(fallback) ? fallback : (samples[type] ?? 'text');

const propertiesOf = (fields: Field[], known: Record<string, unknown> = {}) =>
  fields.length
    ? {
        properties: Object.fromEntries(
          fields.map((field) => [
            field.name,
            isSet(known[field.name]) ? known[field.name] : sampleOf(field),
          ]),
        ),
      }
    : {};

export const addContactCall = (
  fields: Field[],
  { list_id = '', topic_id = '' }: { list_id?: string; topic_id?: string } = {},
): ApiCall => ({
  method: 'POST',
  path: '/contacts',
  body: {
    email: 'ada@example.com',
    first_name: 'Ada',
    last_name: 'Lovelace',
    ...propertiesOf(fields),
    ...(list_id && { segments: [{ id: list_id }] }),
    ...(topic_id && { topics: [{ id: topic_id, subscription: 'opt_in' }] }),
  },
});

export const updateContactCall = (contact: Known, fields: Field[]): ApiCall => ({
  method: 'PATCH',
  path: `/contacts/${encodeURIComponent(contact.email)}`,
  body: { first_name: contact.first_name || 'Ada', ...propertiesOf(fields, contact.properties) },
});

import { expect, it } from 'vitest';
import { segmentSchema } from '../../../packages/shared/src/audience.js';
import {
  cleanSegment,
  describeSegment,
  fieldName,
  fieldOf,
  newRule,
  operatorsOf,
  segmentFields,
  withOperator,
} from './segment-rules';

const fields = segmentFields([
  { name: 'plan', type: 'string' },
  { name: 'seats', type: 'number' },
  { name: 'vip', type: 'boolean' },
  { name: 'renews', type: 'date' },
]);

it('produces definitions the engine accepts for every field and operator', () => {
  const values = {
    string: 'pro',
    number: '3',
    boolean: true,
    date: '2026-01-02',
    subscription: false,
  };
  for (const field of fields)
    for (const { id } of operatorsOf(field)) {
      const rule = { ...withOperator(newRule(field), id, field) };
      if (id !== 'exists') rule.value = values[field.kind];
      const segment = cleanSegment({ mode: 'all', rules: [rule] }, fields);
      expect(segmentSchema.safeParse(segment).success, `${field.id} ${id}`).toBe(true);
    }
});
it('waits for complete rules and stores typed, normalized values', () => {
  const seats = { field: 'properties.seats', op: 'gt' as const, value: '' };
  expect(cleanSegment({ mode: 'all', rules: [] }, fields)).toBeUndefined();
  expect(cleanSegment({ mode: 'all', rules: [seats] }, fields)).toBeUndefined();
  expect(
    cleanSegment({ mode: 'all', rules: [{ ...seats, value: 'many' }] }, fields),
  ).toBeUndefined();
  expect(
    cleanSegment(
      {
        mode: 'any',
        rules: [
          { ...seats, value: '12' },
          { field: 'email', op: 'contains', value: ' @Acme.com ' },
        ],
      },
      fields,
    ),
  ).toEqual({
    mode: 'any',
    rules: [
      { field: 'properties.seats', op: 'gt', value: 12 },
      { field: 'email', op: 'contains', value: '@acme.com' },
    ],
  });
});
it('explains a segment in words, including fields that no longer exist', () => {
  expect(
    describeSegment(
      {
        mode: 'all',
        rules: [
          { field: 'unsubscribed', op: 'eq', value: false },
          { field: 'unsubscribed', op: 'neq', value: false },
          { field: 'properties.plan', op: 'neq', value: 'pro' },
          { field: 'properties.vip', op: 'eq', value: true },
          { field: 'properties.old', op: 'exists' },
        ],
      },
      fields,
    ),
  ).toBe(
    'is subscribed and is unsubscribed and plan is not “pro” and vip is yes and old (deleted) is filled in',
  );
  expect(describeSegment({ mode: 'any', rules: [] }, fields)).toBe('Nobody');
  expect(fieldOf(fields, 'properties.old').kind).toBe('string');
});
it('turns a column header into a field name', () => {
  expect(fieldName('Société / Company')).toBe('societe_company');
  expect(fieldName('2nd Phone ')).toBe('nd_phone');
  expect(fieldName('***')).toBe('');
});

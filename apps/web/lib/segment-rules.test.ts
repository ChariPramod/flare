import { expect, it } from 'vitest';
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

it.each([
  ['email', ['eq', 'neq', 'contains'], 'ada@acme.com', 'ada@acme.com'],
  ['first_name', ['eq', 'neq', 'contains'], 'Ada', 'Ada'],
  ['last_name', ['eq', 'neq', 'contains'], 'Obi', 'Obi'],
  ['unsubscribed', ['eq'], false, false],
  ['properties.plan', ['eq', 'neq', 'contains', 'exists'], 'pro', 'pro'],
  ['properties.seats', ['eq', 'neq', 'gt', 'lt', 'exists'], '3', 3],
  ['properties.vip', ['eq', 'neq', 'exists'], true, true],
  ['properties.renews', ['eq', 'neq', 'exists'], '2026-01-02', '2026-01-02'],
])('produces only definitions the server accepts for %s', (id, operators, typed, stored) => {
  const field = fieldOf(fields, id);
  expect(operatorsOf(field).map((operator) => operator.id)).toEqual(operators);
  for (const { id: op } of operatorsOf(field)) {
    const rule = { ...withOperator(newRule(field), op, field) };
    if (op !== 'exists') rule.value = typed;
    expect(cleanSegment({ mode: 'all', rules: [rule] }, fields)).toEqual({
      mode: 'all',
      rules: [op === 'exists' ? { field: id, op } : { field: id, op, value: stored }],
    });
  }
});
it('covers every field of the segment builder', () => {
  expect(fields.map(({ id }) => id)).toEqual([
    'email',
    'first_name',
    'last_name',
    'unsubscribed',
    'properties.plan',
    'properties.seats',
    'properties.vip',
    'properties.renews',
  ]);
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

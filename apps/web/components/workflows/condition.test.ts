import { describe, expect, it } from 'vitest';
import {
  readRules,
  readSkip,
  skipText,
  toLiteral,
  writeRules,
  writeSkip,
  type Rules,
} from './condition';

const plan = { path: 'payload.plan', operator: 'is', value: 'pro' } as const;
const total = { path: 'payload.total', operator: 'more', value: 20 } as const;

describe('conditions of a workflow step', () => {
  it('says in words when a step runs', () => {
    expect(skipText({ '!=': [{ var: 'payload.plan' }, 'pro'] })).toBe(
      'Only if payload.plan is pro',
    );
    expect(skipText({ '==': [{ var: 'payload.plan' }, 'free'] })).toBe(
      'Skipped if payload.plan is free',
    );
    expect(skipText({ '!': [{ var: 'subscriber.phone' }] })).toBe(
      'Only if subscriber.phone has a value',
    );
    expect(skipText({})).toBeUndefined();
    expect(skipText(undefined)).toBeUndefined();
    expect(skipText({ if: [true, false] })).toBe('Has a custom condition');
  });

  it.each<[string, Rules]>([
    ['one rule', { join: 'and', rules: [plan] }],
    ['a rule with a number', { join: 'and', rules: [total] }],
    ['all of several', { join: 'and', rules: [plan, total] }],
    ['any of several', { join: 'or', rules: [plan, total] }],
    ['a value that is set', { join: 'and', rules: [{ path: 'a', operator: 'set', value: '' }] }],
    ['a value to avoid', { join: 'and', rules: [{ ...plan, operator: 'is-not' }] }],
    ['no value', { join: 'and', rules: [{ path: 'a', operator: 'not-set', value: '' }] }],
    ['a part of a text', { join: 'and', rules: [{ path: 'a', operator: 'contains', value: 'x' }] }],
  ])('reads back %s', (_name, rules) => {
    expect(readRules(writeRules(rules))).toEqual(rules);
    expect(readSkip(writeSkip('only', rules))).toEqual({ mode: 'only', ...rules });
    expect(readSkip(writeSkip('skip', rules))).toEqual({ mode: 'skip', ...rules });
  });

  it('leaves alone what it cannot show as rules', () => {
    expect(readSkip({ '==': [{ '+': [1, 2] }, 3] })).toBeUndefined();
    expect(readSkip({ and: [{ '==': [{ var: 'a' }, 1] }, { some: [] }] })).toBeUndefined();
    expect(readSkip({ '==': [{ var: ['a', 'fallback'] }, 1] })).toBeUndefined();
  });

  it('keeps the type of the value', () => {
    expect(toLiteral('20', 'integer')).toBe(20);
    expect(toLiteral('20', 'string')).toBe('20');
    expect(toLiteral('true', 'boolean')).toBe(true);
    expect(toLiteral('', 'number')).toBe('');
  });
});

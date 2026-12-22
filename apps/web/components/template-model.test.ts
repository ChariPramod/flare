import { describe, expect, it } from 'vitest';
import { diffLines, fallbacksOf, missingWords, variablesFrom } from './template-model';

describe('template variables', () => {
  const known = [
    { key: 'items', type: 'list' as const, fallback_value: null },
    { key: 'name', type: 'string' as const, fallback_value: 'there' },
  ];
  it('goes to fallbacks and back without losing a type', () => {
    const fallbacks = fallbacksOf(known);
    expect(fallbacks).toEqual({ items: null, name: 'there' });
    expect(variablesFrom(JSON.stringify(fallbacks), known)).toEqual([
      { key: 'items', type: 'list' },
      { key: 'name', type: 'string', fallback_value: 'there' },
    ]);
  });
  it('reads the type of a new fallback', () => {
    const text = '{"total":2,"paid":true,"order":{"id":1},"lines":[1],"note":null}';
    expect(variablesFrom(text, []).map(({ type }) => type)).toEqual([
      'number',
      'boolean',
      'object',
      'list',
      'string',
    ]);
  });
  it('refuses anything but one object', () => {
    expect(() => variablesFrom('[1]', [])).toThrow('one JSON object');
    expect(() => variablesFrom('{', [])).toThrow();
  });
});

it('names each missing variable once with every place', () => {
  expect(
    missingWords([
      { name: 'order', part: 'subject', line: 1 },
      { name: 'order', part: 'html', line: 3 },
      { name: 'order', part: 'html', line: 3 },
      { name: 'total', part: 'text', line: 2 },
    ]),
  ).toEqual([
    { name: 'order', where: 'the subject, line 3 of the HTML' },
    { name: 'total', where: 'line 2 of the plain text' },
  ]);
});

it('reads a unified diff', () => {
  const diff =
    '--- version 1\n+++ version 2\n@@ -1,2 +1,2 @@\n <h1>\n-old\n+new\n@@ -9 +9 @@\n--- kept\n\\ No newline at end of file\n';
  expect(diffLines(diff)).toEqual([
    { kind: 'same', text: '<h1>' },
    { kind: 'removed', text: 'old' },
    { kind: 'added', text: 'new' },
    { kind: 'gap', text: '⋯' },
    { kind: 'removed', text: '-- kept' },
  ]);
});

import { expect, it } from 'vitest';
import { columnMap, countText, headOf, importText, rowsOf, type ImportRun } from './contact-import';

const run = (status: ImportRun['status'], counts: Partial<ImportRun['counts']>): ImportRun => ({
  id: '1',
  status,
  created_at: '',
  completed_at: null,
  counts: { total: 0, created: 0, updated: 0, skipped: 0, failed: 0, ...counts },
});

it('counts rows without the header and reads only the start of a large file', () => {
  expect(rowsOf('email\na@x.test\nb@x.test\n')).toBe(2);
  expect(rowsOf('')).toBe(0);
  const large = `email\n${'someone@example.test\n'.repeat(20_000)}`;
  const head = headOf(large).split('\n');
  expect(head).toHaveLength(200);
  expect(head.at(-1)).toBe('someone@example.test');
});
it('never cuts the start inside a quoted cell', () => {
  const text = `email,note\n${'a@x.test,ok\n'.repeat(198)}b@x.test,"two\nlines"\n${'c@x.test,ok\n'.repeat(5)}`;
  expect(headOf(text).split('\n').at(-1)).toBe('a@x.test,ok');
});
it('turns the chosen columns into the map of the import', () => {
  expect(
    columnMap({ Mail: 'email', Vorname: 'first_name', Age: 'properties.age', Junk: '' }, [
      { name: 'age', type: 'number' },
    ]),
  ).toEqual({
    email: 'Mail',
    first_name: 'Vorname',
    properties: { age: { column: 'Age', type: 'number' } },
  });
  expect(columnMap({ Mail: 'email' }, [])).toEqual({ email: 'Mail' });
});
it('says in plain words how an import ended', () => {
  expect(importText(run('completed', { created: 3 })).title).toBe('Import finished');
  expect(importText(run('completed', { failed: 1 })).title).toBe(
    'Import finished, 1 row had a problem',
  );
  expect(importText(run('canceled', { total: 9000, created: 1500 }))).toEqual({
    tone: 'amber',
    title: 'Import stopped after 1,500 of 9,000 rows',
  });
  expect(importText(run('failed', {})).tone).toBe('red');
  expect(countText(run('completed', { created: 1200, skipped: 1 }).counts)).toBe(
    '1,200 new · 1 row skipped',
  );
  expect(countText(run('canceled', {}).counts)).toBe('No contact changed');
});

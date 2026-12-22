import { expect, it } from 'vitest';
import { csvOf } from './csv';

it('writes a table a spreadsheet can read', () => {
  expect(
    csvOf(
      ['Name', 'Sent'],
      [
        ['Welcome, "new"', 3],
        [null, 0],
      ],
    ),
  ).toBe('Name,Sent\r\n"Welcome, ""new""",3\r\n,0\r\n');
});

it('keeps a name from running as a formula', () => {
  expect(csvOf(['Name'], [['=SUM(A1)'], ['-2']])).toBe("Name\r\n'=SUM(A1)\r\n'-2\r\n");
  expect(csvOf(['Change'], [[-2]])).toBe('Change\r\n-2\r\n');
});

import { expect, it } from 'vitest';
import { parseCsv, readSubscribers } from './subscriber-rows';

it('reads quoted cells, line breaks inside them and Windows line ends', () => {
  expect(parseCsv('a,b\r\n"x, ""y""","two\nlines"\r\n\r\n')).toEqual([
    ['a', 'b'],
    ['x, "y"', 'two\nlines'],
  ]);
});
it('matches column names in the usual spellings and leaves empty cells out', () => {
  expect(readSubscribers('subscriberId,First Name,email,plan\nada,Ada,,pro\n')).toEqual({
    ignored: ['plan'],
    rows: [{ subscriber_id: 'ada', first_name: 'Ada' }],
  });
});
it('reads rows pasted from a spreadsheet', () => {
  expect(readSubscribers('subscriber_id\temail\nada\tada@example.com').rows).toEqual([
    { subscriber_id: 'ada', email: 'ada@example.com' },
  ]);
});
it('says what is missing', () => {
  expect(readSubscribers('email\nada@example.com').problem).toContain('subscriber_id');
  expect(readSubscribers('subscriber_id').problem).toContain('no person');
});

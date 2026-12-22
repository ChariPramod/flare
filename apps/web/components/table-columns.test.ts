import { afterEach, expect, it, vi } from 'vitest';
import { readColumns } from './table-columns';

afterEach(() => vi.unstubAllGlobals());
const saved = (value: string | null) => vi.stubGlobal('localStorage', { getItem: () => value });

it('remembers the columns a person chose', () => {
  saved('{"segments":true,"opens":false}');
  expect(readColumns('contacts')).toEqual({ segments: true, opens: false });
});
it('falls back to the usual columns when nothing usable was saved', () => {
  for (const value of [null, '', 'null', '7', '{"opens":"yes"}']) {
    saved(value);
    expect(readColumns('contacts')).toEqual({});
  }
  vi.stubGlobal('localStorage', undefined);
  expect(readColumns('contacts')).toEqual({});
});

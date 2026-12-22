import { describe, expect, it } from 'vitest';
import { changedEntries, localeName, nameList, readEntries } from './content-names';

describe('content names', () => {
  it('names a language and keeps text it does not know', () => {
    expect(localeName('fr_FR')).toBe('French (France)');
    expect(localeName('french')).toBe('french');
  });
  it('shortens a long list of names', () => {
    expect(nameList(['One'])).toBe('One');
    expect(nameList(['One', 'Two', 'Three', 'Four', 'Five'])).toBe('One, Two, Three, and 2 more');
  });
  it('sends only the changed texts, and null for an emptied one', () => {
    const saved = { hello: 'Hello', bye: 'Bye', same: 'Same' };
    expect(changedEntries(saved, { hello: 'Hi', bye: '', same: 'Same', more: 'New' })).toEqual({
      hello: 'Hi',
      bye: null,
      more: 'New',
    });
    expect(changedEntries(saved, { ...saved, empty: '' })).toEqual({});
  });
  it('refuses a file that is not a dictionary', () => {
    expect(readEntries('{"greeting":"Hello"}')).toEqual({ greeting: 'Hello' });
    expect(() => readEntries('{')).toThrow('not valid JSON');
    expect(() => readEntries('["Hello"]')).toThrow('one JSON object');
    expect(() => readEntries('{"count":1}')).toThrow('“count” is not text');
  });
});

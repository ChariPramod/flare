import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  dayForKey,
  formatDay,
  formatMonth,
  localToday,
  monthWeeks,
  timesOfDay,
} from './dates';
import { fileProblem, formatBytes } from './files';
import { filterOptions, groupOptions, matchAt, stepOption } from './options';
import { addTags, emailProblem, splitTags } from './tags';

describe('options', () => {
  const options = [
    { value: 'a', label: 'Opened in 30 days', group: 'Segments' },
    { value: 'b', label: 'São Paulo', group: 'Zones', keywords: 'Brazil' },
    { value: 'c', label: 'New this month', group: 'Segments', disabled: true },
  ];
  const found = (query: string) => filterOptions(options, query).map(({ value }) => value);
  it('matches every word, without case or accents', () => {
    expect(found('')).toEqual(['a', 'b', 'c']);
    expect(found('30 open')).toEqual(['a']);
    expect(found('sao')).toEqual(['b']);
    expect(found('brazil')).toEqual(['b']);
    expect(found('zzz')).toEqual([]);
  });
  it('keeps the options of one group together', () => {
    expect(groupOptions(options).map(({ name, items }) => [name, items.length])).toEqual([
      ['Segments', 2],
      ['Zones', 1],
    ]);
  });
  it('finds the matching part of a label', () => {
    expect(matchAt('São Paulo', 'sao')).toEqual([0, 3]);
    expect(matchAt('New this month', 'this')).toEqual([4, 8]);
    expect(matchAt('Lagos', 'x')).toBeNull();
    expect(matchAt('Lagos', '')).toBeNull();
  });
  it('steps past disabled options and wraps', () => {
    expect(stepOption(options, -1, 'ArrowDown')).toBe(0);
    expect(stepOption(options, 1, 'ArrowDown')).toBe(0);
    expect(stepOption(options, 0, 'ArrowUp')).toBe(1);
    expect(stepOption(options, 0, 'End')).toBe(1);
    expect(stepOption([], 0, 'Home')).toBe(-1);
  });
});

describe('tags', () => {
  it('splits a pasted list, with names and any separator', () => {
    expect(splitTags('Maya Okafor <maya@a.example>, leo@a.example;ines@a.example\ntom')).toEqual([
      'maya@a.example',
      'leo@a.example',
      'ines@a.example',
      'tom',
    ]);
    expect(splitTags(' , ')).toEqual([]);
  });
  it('drops repeats and hands back what is over the limit', () => {
    expect(addTags(['a@x.co'], ['A@x.co', 'b@x.co', 'c@x.co'], 2)).toEqual({
      tags: ['a@x.co', 'b@x.co'],
      rest: ['c@x.co'],
    });
  });
  it('says what is wrong with an address', () => {
    expect(emailProblem('maya@northwind.example')).toBeNull();
    expect(emailProblem('maya')).toMatch(/@/);
    expect(emailProblem('@northwind.example')).toMatch(/before/);
    expect(emailProblem('maya@northwind')).toMatch(/domain/);
    expect(emailProblem('maya@northwind.')).toMatch(/domain/);
    expect(emailProblem('a@b@c.co')).toMatch(/one @/);
  });
});

describe('files', () => {
  const rules = { extensions: ['.csv'], maxBytes: 10_000_000 };
  it('prints sizes', () => {
    expect([0, 999, 184_320, 999_600, 10_000_000, 12_340_000].map(formatBytes)).toEqual([
      '0 B',
      '999 B',
      '184 KB',
      '1 MB',
      '10 MB',
      '12.3 MB',
    ]);
  });
  it('accepts, or says why not', () => {
    expect(fileProblem({ name: 'Contacts.CSV', size: 20 }, rules)).toBeNull();
    expect(fileProblem({ name: 'list.pdf', size: 20 }, rules)).toBe('list.pdf is not a CSV file');
    expect(fileProblem({ name: 'list.csv', size: 0 }, rules)).toBe('list.csv is empty');
    expect(fileProblem({ name: 'list.csv', size: 24_000_000 }, rules)).toBe(
      'list.csv is 24 MB. The limit is 10 MB',
    );
  });
});

describe('dates', () => {
  it('moves by calendar days and months', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-03-31', -1)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
  });
  it('always shows six weeks from Monday', () => {
    const weeks = monthWeeks('2026-12');
    expect(weeks).toHaveLength(6);
    expect(weeks[0]![0]).toBe('2026-11-30');
    expect(weeks[5]![6]).toBe('2027-01-10');
    expect(monthWeeks('2027-02')[0]![0]).toBe('2027-02-01');
  });
  it('answers the keys of a grid', () => {
    const keys = ['ArrowLeft', 'ArrowDown', 'Home', 'End', 'PageDown', 'a'];
    expect(keys.map((key) => dayForKey('2026-12-24', key))).toEqual([
      '2026-12-23',
      '2026-12-31',
      '2026-12-21',
      '2026-12-27',
      '2027-01-24',
      null,
    ]);
  });
  it('prints days, months and times', () => {
    expect(formatDay('2026-12-24')).toBe('Thu, Dec 24, 2026');
    expect(formatMonth('2026-12')).toBe('December 2026');
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(timesOfDay(30).slice(0, 3)).toEqual(['00:00', '00:30', '01:00']);
    expect(timesOfDay(30)).toHaveLength(48);
  });
});

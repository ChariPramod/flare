import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  bandEdges,
  clampDay,
  dayForKey,
  formatDay,
  formatMonth,
  formatRange,
  localToday,
  monthWeeks,
  orderRange,
  rangePresets,
  timesOfDay,
} from './dates';
import { fileProblem, formatBytes, formatSent } from './files';
import { fitNumber, parseNumber, showNumber, stepNumber } from './numbers';
import {
  chooseAll,
  filterOptions,
  groupOptions,
  matchAt,
  stepOption,
  toggleValue,
} from './options';
import { addTags, emailProblem, fitCount, splitTags } from './tags';
import {
  formatTime,
  fromDraft,
  localHourCycle,
  parseTime,
  setPm,
  showPart,
  stepPart,
  toDraft,
  typeDigit,
  type HourCycle,
  type TimePart,
} from './times';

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
  it('chooses one, all that can be chosen, and lets go', () => {
    expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
    expect(chooseAll(['b'], options)).toEqual(['b', 'a']);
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

describe('tags on one line', () => {
  it('keeps room for the count unless every tag fits', () => {
    expect(fitCount([50, 50, 50], 158, 4, 30)).toBe(3);
    expect(fitCount([50, 50, 50], 157, 4, 30)).toBe(2);
    expect(fitCount([50, 50, 50], 137, 4, 30)).toBe(1);
    expect(fitCount([200, 50], 100, 4, 30)).toBe(0);
    expect(fitCount([], 100, 4, 30)).toBe(0);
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
  it('prints how much has gone up', () => {
    expect(formatSent(5_100_000, 8_200_000)).toBe('5.1 of 8.2 MB');
    expect(formatSent(300_000, 8_200_000)).toBe('300 KB of 8.2 MB');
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

describe('date ranges', () => {
  it('orders two days and keeps a day inside its limits', () => {
    expect(orderRange('2026-12-21', '2026-12-06')).toEqual({
      start: '2026-12-06',
      end: '2026-12-21',
    });
    expect(clampDay('2026-12-01', '2026-12-05', '2026-12-20')).toBe('2026-12-05');
    expect(clampDay('2026-12-25', undefined, '2026-12-20')).toBe('2026-12-20');
  });
  it('prints a range without saying anything twice', () => {
    expect(formatRange({ start: '2026-12-06', end: '2026-12-21' })).toBe('Dec 6 – 21, 2026');
    expect(formatRange({ start: '2026-11-28', end: '2026-12-04' })).toBe('Nov 28 – Dec 4, 2026');
    expect(formatRange({ start: '2026-12-30', end: '2027-01-02' })).toBe(
      'Dec 30, 2026 – Jan 2, 2027',
    );
    expect(formatRange({ start: '2026-12-06', end: '2026-12-06' })).toBe('Dec 6, 2026');
  });
  it('offers ranges that count today', () => {
    const presets = rangePresets('2026-12-22', undefined, '2026-12-22');
    expect(presets.map(({ range }) => [range.start, range.end])).toEqual([
      ['2026-12-16', '2026-12-22'],
      ['2026-11-23', '2026-12-22'],
      ['2026-12-01', '2026-12-22'],
    ]);
  });
  it('rounds the band at the ends of a week and of a month', () => {
    const range = { start: '2026-12-22', end: '2027-01-05' };
    expect(bandEdges('2026-12-21', range)).toBeNull();
    expect(bandEdges('2026-12-22', range)).toEqual({ from: 'middle', to: 'flat' });
    expect(bandEdges('2026-12-27', range)).toEqual({ from: 'flat', to: 'round' });
    expect(bandEdges('2026-12-31', range)).toEqual({ from: 'flat', to: 'round' });
    expect(bandEdges('2027-01-01', range)).toEqual({ from: 'round', to: 'flat' });
    expect(bandEdges('2027-01-05', range)).toEqual({ from: 'flat', to: 'middle' });
    expect(bandEdges('2026-12-22', { start: '2026-12-22', end: '2026-12-22' })).toBeNull();
  });
});

describe('times', () => {
  const type = (part: TimePart, digits: string, cycle: HourCycle, pm = false) => {
    let state = { draft: toDraft(null, pm), typed: '', done: false };
    for (const digit of digits) state = typeDigit(state.draft, part, state.typed, digit, cycle);
    return [state.draft[part], state.done];
  };
  it('moves on as soon as a part cannot take another digit', () => {
    expect(type('hour', '1', 24)).toEqual([1, false]);
    expect(type('hour', '14', 24)).toEqual([14, true]);
    expect(type('hour', '3', 24)).toEqual([3, true]);
    expect(type('hour', '29', 24)).toEqual([9, true]);
    expect(type('minute', '6', 24)).toEqual([6, true]);
    expect(type('minute', '05', 24)).toEqual([5, true]);
  });
  it('reads twelve-hour clocks', () => {
    expect(type('hour', '12', 12)).toEqual([0, true]);
    expect(type('hour', '12', 12, true)).toEqual([12, true]);
    expect(type('hour', '02', 12, true)).toEqual([14, true]);
    expect(type('hour', '0', 12)).toEqual([null, false]);
    expect(type('hour', '00', 12)).toEqual([null, false]);
    expect(showPart(toDraft('00:05'), 'hour', 12)).toBe('12');
    expect(showPart(toDraft('14:05'), 'hour', 12)).toBe('02');
    expect(fromDraft(setPm(toDraft('09:30'), true))).toBe('21:30');
    expect(fromDraft(setPm(toDraft('12:30'), false))).toBe('00:30');
    expect([formatTime('14:05', 12), formatTime('00:05', 12), formatTime('14:05', 24)]).toEqual([
      '2:05 PM',
      '12:05 AM',
      '14:05',
    ]);
  });
  it('steps around the clock', () => {
    expect(fromDraft(stepPart(toDraft('23:59'), 'hour', 1))).toBe('00:59');
    expect(fromDraft(stepPart(toDraft('09:00'), 'minute', -1))).toBe('09:59');
    expect(stepPart(toDraft(null), 'hour', 1).hour).toBe(0);
    expect(stepPart(toDraft(null), 'minute', -1).minute).toBe(59);
    expect(stepPart(toDraft('11:00'), 'hour', 1).pm).toBe(true);
    expect(fromDraft(toDraft(null))).toBeNull();
  });
  it('reads a pasted time and the locale', () => {
    expect(['14:30', '2:30 pm', '9am', '12 AM', '25:00', '14', 'noon'].map(parseTime)).toEqual([
      '14:30',
      '14:30',
      '09:00',
      '00:00',
      null,
      null,
      null,
    ]);
    expect([localHourCycle('en-US'), localHourCycle('fr-FR')]).toEqual([12, 24]);
  });
});

describe('numbers', () => {
  it('stays inside its limits and on its steps', () => {
    const rules = { min: 1, max: 10_000 };
    expect([stepNumber(1, -1, rules), stepNumber(9_999, 10, rules)]).toEqual([1, 10_000]);
    expect(stepNumber(null, 1, rules)).toBe(1);
    expect(stepNumber(130, 1, { min: 0, step: 50 })).toBe(150);
    expect(stepNumber(130, -1, { min: 0, step: 50 })).toBe(100);
    expect(stepNumber(0.05, 1, { min: 0, max: 1, step: 0.001 })).toBe(0.051);
    expect(fitNumber(1.23456, { step: 0.01 })).toBe(1.23);
  });
  it('reads and prints thousands', () => {
    expect(['1,200', ' 40 ', '-3.5', '', '12a', '.'].map(parseNumber)).toEqual([
      1200,
      40,
      -3.5,
      null,
      null,
      null,
    ]);
    expect([showNumber(1200), showNumber(0.05, 0.001), showNumber(null)]).toEqual([
      '1,200',
      '0.05',
      '',
    ]);
  });
});

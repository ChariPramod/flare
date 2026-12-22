import { describe, expect, it } from 'vitest';
import { filterCommands, matchParts, stepRow } from './command-filter';
import { dragShade, shouldDismiss } from './drag-dismiss';
import { moved } from './input-modality';

describe('command filter', () => {
  const groups = [
    { heading: 'Pages', items: [{ id: 'c', title: 'Contacts', keywords: 'audience' }] },
    { heading: 'Actions', items: [{ id: 'n', title: 'New campaign', hint: 'Start a draft' }] },
  ];
  const found = (query: string) =>
    filterCommands(groups, query).flatMap(({ items }) => items.map(({ id }) => id));
  it('matches every word in the title, keywords or heading, not the hint', () => {
    expect(found('')).toEqual(['c', 'n']);
    expect(found('AUDIENCE')).toEqual(['c']);
    expect(found('campaign new')).toEqual(['n']);
    expect(found('draft')).toEqual([]);
    expect(found('actions')).toEqual(['n']);
    expect(found('new contacts')).toEqual([]);
  });
  it('leaves out empty groups', () => {
    expect(filterCommands(groups, 'contacts').map(({ heading }) => heading)).toEqual(['Pages']);
  });
  it('splits a title around the letters that match', () => {
    expect(matchParts('Newsletter', 'NEW ')).toEqual(['', 'New', 'sletter']);
    expect(matchParts('Contacts', 'zzz')).toBeNull();
    expect(matchParts('Contacts', ' ')).toBeNull();
  });
  it('wraps at both ends', () => {
    expect(stepRow(2, 3, 1)).toBe(0);
    expect(stepRow(0, 3, -1)).toBe(2);
    expect(stepRow(0, 0, 1)).toBe(0);
  });
});

describe('drag to dismiss', () => {
  it('closes on a flick or past the share of its size', () => {
    expect(shouldDismiss(30, 800, 480)).toBe(true);
    expect(shouldDismiss(200, 0, 480)).toBe(true);
    expect(shouldDismiss(100, 100, 480)).toBe(false);
  });
  it('stays when thrown back or pulled inward', () => {
    expect(shouldDismiss(300, -400, 480)).toBe(false);
    expect(shouldDismiss(-20, 900, 480)).toBe(false);
  });
  it('fades the scrim with the distance', () => {
    expect(dragShade(120, 480)).toBe(0.75);
    expect(dragShade(-10, 480)).toBe(1);
    expect(dragShade(900, 480)).toBe(0);
    expect(dragShade(10, 0)).toBe(1);
  });
});

it('ignores pointer events without movement', () => {
  expect(moved({ movementX: 0, movementY: 0 })).toBe(false);
  expect(moved({ movementX: 1, movementY: 0 })).toBe(true);
});

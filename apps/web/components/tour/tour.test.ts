import { expect, it } from 'vitest';
import { searchGroups } from '../navigation';
import { settingsParts } from '../settings/parts';
import { boxOf, clearOf, layoutOf, veilPath, type Box } from './geometry';
import { lookCloser, pageStops, planTour, progressOf } from './plan';
import { pageTours } from './pages';
import type { PageTour } from './types';

const emails: PageTour = {
  page: 'emails',
  summary: 'What was sent.',
  how: ['Open a row.'],
  steps: [
    { target: 'emails-list', title: 'Find', text: 'Search.' },
    { target: 'emails-send', title: 'Send', text: 'Write.' },
  ],
};
const groups = searchGroups('developer').slice(0, 5);
const plan = planTour(groups, new Map([['emails', emails]]), (page) => `About ${page}`);

it('visits every page of the view once, in menu order', () => {
  const pages = groups.flatMap(({ items }) => items.map(([page]) => page));
  expect(plan.stops.map(({ page }) => page)).toEqual(pages);
  expect(new Set(pages).size).toBe(pages.length);
  expect(plan.stops.find(({ page }) => page === 'emails')).toMatchObject({
    text: 'What was sent.',
    target: 'emails-list',
    deeper: 2,
  });
  expect(plan.stops.find(({ page }) => page === 'domains')!.text).toBe('About domains');
});

it('adds the steps of a page behind it and counts them', () => {
  const at = plan.stops.findIndex(({ page }) => page === 'emails');
  const stops = lookCloser(plan.stops, at, emails);
  expect(stops).toHaveLength(plan.stops.length + 2);
  expect(stops[at]!.deeper).toBeUndefined();
  expect(progressOf(stops, at)).toMatchObject({ at: 1, text: '1 of 6' });
  expect(progressOf(stops, at + 2)).toMatchObject({ at: 1, text: 'Step 2 of 2' });
  expect(progressOf(stops, at + 3)).toMatchObject({ at: 2, text: '2 of 6' });
  expect(progressOf(pageStops(emails, 'Emails'), 1)).toEqual({ at: 2, of: 2, text: '2 of 2' });
});

it('keeps the last part in sight when a step names none', () => {
  const steps = [{ title: 'One', text: '1' }, emails.steps[1]!, { title: 'Three', text: '3' }];
  const targets = (tour: PageTour, list = tour.steps) =>
    pageStops(tour, 'Emails', list).map(({ target }) => target);
  expect(targets({ ...emails, focus: 'emails-list', steps })).toEqual([
    'emails-list',
    'emails-send',
    'emails-send',
  ]);
  expect(targets(emails, steps)).toEqual(['', 'emails-send', 'emails-send']);
});

it('writes page tours that stand alone', () => {
  for (const tour of pageTours.values()) {
    expect(tour.how.length, tour.page).toBeLessThanOrEqual(3);
    expect(tour.steps.length, tour.page).toBeGreaterThan(0);
    for (const step of [...tour.steps, ...(tour.detail ?? [])]) {
      expect(step.title.length, `${tour.page}: ${step.title}`).toBeLessThanOrEqual(60);
      expect(step.text.length, `${tour.page}: ${step.title}`).toBeLessThanOrEqual(260);
    }
  }
});

it('explains every part of Settings', () => {
  const explained = new Set(pageTours.get('settings')!.detail!.map(({ part }) => part));
  expect(settingsParts.filter(({ id }) => !explained.has(id))).toEqual([]);
});

const view = { width: 1440, height: 900 };
const card = { width: 384, height: 300 };
const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

it('keeps the card in its corner and shows all of a part that is clear of it', () => {
  for (const box of [
    { x: 360, y: 340, width: 1040, height: 180 },
    { x: 1270, y: 90, width: 130, height: 50 },
    { x: 20, y: 850, width: 200, height: 40 },
  ])
    expect(layoutOf(box, card, view)).toEqual({ corner: 'bottom-right', shown: box });
  expect(layoutOf(null, card, view)).toEqual({ corner: 'bottom-right', shown: null });
});

it('never puts the card over what it shows', () => {
  const dock = { x: 1040, y: 584, ...card };
  for (const box of [
    { x: 350, y: 60, width: 1060, height: 830 },
    { x: 350, y: 180, width: 1060, height: 520 },
    { x: 4, y: 4, width: 1432, height: 892 },
    { x: 700, y: 560, width: 700, height: 330 },
  ]) {
    const { corner, shown } = layoutOf(box, card, view);
    expect(corner).toBe('bottom-right');
    expect(apart(shown!, dock)).toBe(true);
    expect(shown!.width * shown!.height).toBeGreaterThan(90000);
  }
});

it('moves the card away when it would hide the whole part', () => {
  const box = { x: 1060, y: 620, width: 340, height: 240 };
  expect(clearOf(box, { x: 1040, y: 584, ...card })).toBeNull();
  expect(layoutOf(box, card, view)).toEqual({ corner: 'top-right', shown: box });
});

it('shows the part above the card on a phone', () => {
  const phone = { width: 390, height: 844 };
  const { corner, shown } = layoutOf(
    { x: 8, y: 60, width: 374, height: 700 },
    { width: 366, height: 320 },
    phone,
  );
  expect(corner).toBe('bottom-right');
  expect(shown!.y + shown!.height).toBeLessThan(844 - 320 - 16);
});

it('closes the blur when there is nothing to show', () => {
  const box = { x: 10, y: 10, width: 100, height: 50 };
  const openings = (holes: (Box | null)[]) => veilPath(view, holes).split('M').length - 2;
  expect(openings([null, null])).toBe(0);
  expect(openings([box, null])).toBe(1);
  expect(openings([box, box])).toBe(2);
});

it('ignores a target that is out of sight', () => {
  const at = (top: number) =>
    ({ getBoundingClientRect: () => new DOMRectLike(100, top, 200, 40) }) as unknown as Element;
  expect(boxOf(at(100), view)).toMatchObject({ x: 94, y: 94, width: 212, height: 52 });
  expect(boxOf(at(2000), view)).toBeNull();
});

class DOMRectLike {
  constructor(
    readonly left: number,
    readonly top: number,
    readonly width: number,
    readonly height: number,
  ) {}
  get right() {
    return this.left + this.width;
  }
  get bottom() {
    return this.top + this.height;
  }
}

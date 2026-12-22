import { expect, it } from 'vitest';
import { searchGroups } from '../navigation';
import { settingsParts } from '../settings/parts';
import { boxOf, placeCard, veilPath } from './geometry';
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
const inside = ({ x, y }: { x: number; y: number }) =>
  x >= 0 && y >= 0 && x + card.width <= view.width && y + card.height <= view.height;

it('puts the card beside the target and always on the screen', () => {
  expect(placeCard({ x: 100, y: 100, width: 200, height: 40 }, card, view)).toEqual({
    x: 316,
    y: 100,
  });
  expect(placeCard({ x: 1270, y: 90, width: 130, height: 50 }, card, view)).toEqual({
    x: 1040,
    y: 156,
  });
  for (const box of [
    { x: 0, y: 0, width: 1440, height: 900 },
    { x: 350, y: 60, width: 1050, height: 830 },
    { x: 20, y: 850, width: 200, height: 40 },
    null,
  ])
    expect(inside(placeCard(box, card, view))).toBe(true);
});

it('draws the same shape with and without a target, so it can move', () => {
  const commands = (path: string) => path.replace(/[^A-Z]/g, '');
  const box = { x: 10, y: 10, width: 100, height: 50 };
  expect(commands(veilPath(view, [null, null]))).toBe(commands(veilPath(view, [box, box])));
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

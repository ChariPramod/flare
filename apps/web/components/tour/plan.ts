import type { NavigationGroup } from '../navigation';
import type { PageTour, TourStop } from './types';

export type Chapter = { name: string; label: string; first: number; pages: string[] };
export type Plan = { stops: TourStop[]; chapters: Chapter[] };

const chapterNames: Record<string, string> = {
  NOTIFICATIONS: 'Notifications',
  CAMPAIGNS: 'Campaigns',
  SENDING: 'Sending',
  EMAIL: 'Email',
  MONITORING: 'Monitoring',
  CONFIGURATION: 'Configuration',
  ACCOUNT: 'Account',
};

export function planTour(
  groups: NavigationGroup[],
  tours: Map<string, PageTour>,
  describe: (page: string) => string | undefined,
): Plan {
  const stops: TourStop[] = [];
  const chapters: Chapter[] = [];
  for (const { name, items } of groups) {
    const chapter: Chapter = {
      name,
      label: chapterNames[name] ?? name,
      first: stops.length,
      pages: [],
    };
    for (const [page, title] of items) {
      const tour = tours.get(page);
      chapter.pages.push(page);
      stops.push({
        key: page,
        page,
        chapter: name,
        title,
        text: tour?.summary ?? describe(page) ?? '',
        how: tour?.how,
        target: tour?.focus ?? tour?.steps[0]?.target ?? '',
        deeper: tour?.steps.length || undefined,
      });
    }
    if (chapter.pages.length) chapters.push(chapter);
  }
  return { stops, chapters };
}

export function pageStops(tour: PageTour, chapter: string, steps = tour.steps): TourStop[] {
  let target = steps === tour.steps ? (tour.focus ?? '') : '';
  return steps.map((step, index) => {
    target = step.target ?? target;
    return { ...step, target, key: `${tour.page}/${index}`, page: tour.page, chapter };
  });
}

export function lookCloser(stops: TourStop[], index: number, tour: PageTour): TourStop[] {
  const stop = stops[index]!;
  return [
    ...stops.slice(0, index),
    { ...stop, deeper: undefined },
    ...pageStops(tour, stop.chapter),
    ...stops.slice(index + 1),
  ];
}

export const isDetail = (stop: TourStop) => stop.key.includes('/');

export const endOfTour = 'All done';

export function progressOf(stops: TourStop[], index: number) {
  const stop = stops[index]!;
  const details = stops.filter((other) => other.page === stop.page && isDetail(other));
  const step = details.indexOf(stop) + 1;
  const pages = stops.filter((other) => other.chapter === stop.chapter && !isDetail(other));
  if (!pages.length) return { at: step, of: details.length, text: `${step} of ${details.length}` };
  const at = pages.findIndex((other) => other.page === stop.page) + 1;
  const text = step ? `Step ${step} of ${details.length}` : `${at} of ${pages.length}`;
  return { at, of: pages.length, text: stop.chapter === endOfTour ? '' : text };
}

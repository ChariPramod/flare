'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { Session } from '../../lib/api';
import { pageDetails } from '../command-palette';
import { landingPage, pageId, pageTitle, searchGroups, type WorkspaceView } from '../navigation';
import { writeAddress } from '../sending-list';
import { useSetup } from '../side-panel/use-setup';
import { endOfTour, lookCloser, pageStops, planTour, type Chapter } from './plan';
import { pageTours } from './pages';
import { tourRequested, type TourRequest } from './start';
import { readTour, writeTour } from './store';
import { Tour } from './tour';
import type { PageTour, TourStop } from './types';
import { Welcome } from './welcome';

type Run = {
  kind: 'all' | 'page';
  view: WorkspaceView;
  stops: TourStop[];
  chapters: Chapter[];
  index: number;
};

const isObject = (page: string, id?: string) =>
  Boolean(id) && page !== 'settings' && (page !== 'audience' || id!.includes('/'));
const stepsOf = (tour: PageTour | undefined, page: string, id?: string) =>
  tour?.detail && (isObject(page, id) || (page === 'settings' && id))
    ? tour.detail.filter(({ part }) => !part || part === id)
    : tour?.steps;
const ownPages = (view: WorkspaceView) =>
  searchGroups(view).filter(({ name }) => name !== 'DEVELOPER PAGES' && name !== 'CAMPAIGNS VIEW');
const planOf = (view: WorkspaceView) =>
  planTour(ownPages(view), pageTours, (page) => pageDetails[page]?.description);
const counts = {
  campaigns: ownPages('campaigns').flatMap(({ items }) => items).length,
  developer: ownPages('developer').flatMap(({ items }) => items).length,
};

export function TourHost({
  session,
  view,
  section,
  id,
  onSwitchView,
  onOpen,
}: {
  session: Session;
  view: WorkspaceView;
  section: string;
  id?: string;
  onSwitchView: (view: WorkspaceView) => void;
  onOpen: (href: string) => boolean;
}) {
  const user = session.user.id;
  const page = pageId(section);
  const asked = useSearchParams().get('tour');
  const [run, setRun] = useState<Run>();
  const [welcome, setWelcome] = useState<'first' | 'again'>();
  const { setup } = useSetup(session, Boolean(run) && session.principal.role !== 'viewer');
  const next = setup?.next;

  const move = (current: Run, index: number) => {
    const stop = current.stops[index];
    if (!stop) return;
    const here = stop.page === page && (current.kind === 'page' || !isObject(page, id));
    if (!here && !onOpen(`/${stop.page}`)) return;
    setRun({ ...current, index });
  };
  const startAll = (chosen: WorkspaceView, from?: string) => {
    const { stops, chapters } = planOf(chosen);
    const end: TourStop = {
      key: 'end',
      page: landingPage(chosen),
      chapter: endOfTour,
      title: 'You know your way around',
      text: 'The ? at the top of every page explains that page again, and holds the rest of this tour.',
    };
    const first = Math.max(
      0,
      stops.findIndex((stop) => stop.page === from),
    );
    writeTour(user, { seen: true });
    setWelcome(undefined);
    if (chosen !== view) onSwitchView(chosen);
    move({ kind: 'all', view: chosen, stops: [...stops, end], chapters, index: 0 }, first);
  };
  const startPage = () => {
    const tour = pageTours.get(page);
    const steps = stepsOf(tour, page, id);
    const title = pageTitle(view, section);
    const stops: TourStop[] =
      tour && steps?.length
        ? pageStops(tour, title, steps)
        : [
            {
              key: `${page}/0`,
              page,
              chapter: title,
              title,
              text: tour?.summary ?? pageDetails[page]?.description ?? '',
              how: tour?.how,
            },
          ];
    setRun({ kind: 'page', view, stops, chapters: [], index: 0 });
  };
  const request = useEffectEvent((what: TourRequest) => {
    if (what === 'page') return startPage();
    const paused = readTour(user).paused;
    if (what === 'resume' && paused) return startAll(paused.view, paused.page);
    setWelcome('again');
  });
  const greet = useEffectEvent(() => {
    if (run || welcome || readTour(user).seen) return;
    if (id || page !== landingPage(view) || document.querySelector('[role="dialog"]')) return;
    setWelcome('first');
  });
  useEffect(() => {
    const listener = (event: Event) => request((event as CustomEvent<TourRequest>).detail);
    window.addEventListener(tourRequested, listener);
    return () => window.removeEventListener(tourRequested, listener);
  }, []);
  useEffect(() => {
    const timer = setTimeout(greet, 700);
    return () => clearTimeout(timer);
  }, [page, id, view]);
  useEffect(() => {
    if (asked === null) return;
    const timer = setTimeout(() => {
      writeAddress('', { tour: '' });
      request('page');
    }, 300);
    return () => clearTimeout(timer);
  }, [asked]);

  const leave = useCallback(
    (finished: boolean) => {
      if (run?.kind === 'all') {
        const memory = readTour(user);
        const stop = run.stops[run.index]!;
        writeTour(user, {
          paused: finished || stop.key === 'end' ? undefined : { view: run.view, page: stop.page },
          finished: finished
            ? [...new Set([...(memory.finished ?? []), run.view])]
            : memory.finished,
        });
      }
      setRun(undefined);
    },
    [run, user],
  );

  const stop = run?.stops[run.index];
  const stops =
    run && next
      ? run.stops.map((value) =>
          value.key === 'end'
            ? { ...value, how: [next.text], action: { label: next.action, href: next.href } }
            : value,
        )
      : run?.stops;
  return (
    <>
      <Welcome
        open={Boolean(welcome)}
        first={welcome === 'first'}
        name={session.user.name}
        view={view}
        pages={counts}
        onStart={(chosen) => startAll(chosen)}
        onClose={() => {
          writeTour(user, { seen: true });
          setWelcome(undefined);
        }}
      />
      {run && stop && stops && (
        <Tour
          stops={stops}
          chapters={run.chapters}
          index={run.index}
          ready={stop.page === page && (run.kind === 'page' || !isObject(page, id))}
          onMove={(index) => move(run, index)}
          onLookCloser={() => {
            const tour = pageTours.get(stop.page);
            if (tour)
              setRun({
                ...run,
                stops: lookCloser(run.stops, run.index, tour),
                index: run.index + 1,
              });
          }}
          onOpen={(href) => {
            leave(false);
            onOpen(href);
          }}
          onLeave={leave}
        />
      )}
    </>
  );
}

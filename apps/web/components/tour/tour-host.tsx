'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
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
  left?: 'home' | 'here';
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
  mayLeave,
  onGo,
}: {
  session: Session;
  view: WorkspaceView;
  section: string;
  id?: string;
  onSwitchView: (view: WorkspaceView) => void;
  mayLeave: () => boolean;
  onGo: (href: string, how: 'push' | 'replace') => void;
}) {
  const user = session.user.id;
  const page = pageId(section);
  const asked = useSearchParams().get('tour');
  const [run, setRun] = useState<Run>();
  const [welcome, setWelcome] = useState<'first' | 'again'>();
  const { setup } = useSetup(session, Boolean(run) && session.principal.role !== 'viewer');
  const next = setup?.next;

  const trail = useRef({ rooted: false, pushed: false, stop: '' });
  const home = landingPage(run?.view ?? view);
  const atHome = page === home && !id;
  const stop = run?.stops[run.index];
  const here = stop?.page === page && (run?.kind === 'page' || !isObject(page, id));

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
    if (!mayLeave()) return;
    writeTour(user, { seen: true });
    setWelcome(undefined);
    if (chosen !== view) onSwitchView(chosen);
    trail.current = { rooted: false, pushed: false, stop: '' };
    setRun({ kind: 'all', view: chosen, stops: [...stops, end], chapters, index: first });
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
              target: '',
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

  const walk = useEffectEvent(() => {
    if (!run || !stop || run.left || run.kind === 'page') return;
    if (!trail.current.rooted) {
      if (!atHome) return onGo(`/${home}`, 'replace');
      trail.current.rooted = true;
    }
    if (!atHome) trail.current.pushed = true;
    if (trail.current.stop === stop.key) return;
    trail.current.stop = stop.key;
    writeTour(user, {
      paused: stop.key === 'end' ? undefined : { view: run.view, page: stop.page },
    });
    if (!here) onGo(`/${stop.page}`, trail.current.pushed ? 'replace' : 'push');
  });
  useEffect(() => walk(), [run, page, id]);

  const wentBack = useEffectEvent(() => {
    if (!run) return;
    if (run.kind === 'page') return setRun({ ...run, left: 'here' });
    setRun({ ...run, left: 'home' });
    if (location.pathname !== `/${home}`) onGo(`/${home}`, 'replace');
  });
  useEffect(() => {
    const listener = () => wentBack();
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);

  const gone = run?.left === 'here' || (run?.left === 'home' && atHome);
  useEffect(() => {
    if (!run?.left) return;
    const timer = setTimeout(() => setRun(undefined), gone ? 240 : 4000);
    return () => clearTimeout(timer);
  }, [run?.left, gone]);

  const leave = (finished: boolean) => {
    if (!run) return;
    if (run.kind === 'page') return setRun({ ...run, left: 'here' });
    if (finished)
      writeTour(user, {
        paused: undefined,
        finished: [...new Set([...(readTour(user).finished ?? []), run.view])],
      });
    setRun({ ...run, left: 'home' });
    if (trail.current.pushed) history.back();
    else if (!atHome) onGo(`/${home}`, 'replace');
  };
  const openFrom = (href: string) => {
    if (!run || !mayLeave()) return;
    const whole = run.kind === 'all';
    if (whole)
      writeTour(user, {
        paused: undefined,
        finished: [...new Set([...(readTour(user).finished ?? []), run.view])],
      });
    setRun({ ...run, left: 'here' });
    onGo(href, whole && trail.current.pushed ? 'replace' : 'push');
  };

  const stops =
    run?.kind === 'all'
      ? run.stops.map((value) =>
          value.key === 'end' && next
            ? { ...value, how: [next.text], action: { label: next.action, href: next.href } }
            : { ...value, action: undefined },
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
          ready={here}
          whole={run.kind === 'all'}
          state={gone ? 'gone' : run.left ? 'leaving' : 'open'}
          onMove={(index) => setRun({ ...run, index })}
          onLookCloser={() => {
            const tour = pageTours.get(stop.page);
            if (tour)
              setRun({
                ...run,
                stops: lookCloser(run.stops, run.index, tour),
                index: run.index + 1,
              });
          }}
          onOpen={openFrom}
          onLeave={leave}
        />
      )}
    </>
  );
}

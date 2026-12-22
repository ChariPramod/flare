'use client';

import { useEffect, useState } from 'react';
import { boxOf, sameBox, type Box, type Size } from './geometry';

const patience = 2600;

const visible = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) => element.getClientRects().length > 0 && !element.closest('[inert]'),
  );
const anchor = (name: string) => visible(`[data-tour~="${CSS.escape(name)}"]`);
const rowOf = (page: string) =>
  visible(`#workspace-navigation [data-slot="nav-row"][href="/${CSS.escape(page)}"]`);

function bringIntoView(element: Element, height: number, narrow: boolean) {
  const content = document.getElementById('main-content')?.parentElement;
  if (!content?.contains(element)) return;
  const inside = getComputedStyle(content).overflowY !== 'visible';
  const box = element.getBoundingClientRect();
  const frame = inside ? content.getBoundingClientRect() : { top: 0, height };
  const atTop = narrow || box.height > height * 0.6;
  const room = atTop ? 12 : Math.max(12, (frame.height - box.height) / 2);
  (inside ? content : document.documentElement).scrollTop += box.top - frame.top - room;
}

export type Spotlight = {
  view: Size;
  main: Box | null;
  row: Box | null;
  settled: boolean;
};

const nothing: Spotlight = { view: { width: 0, height: 0 }, main: null, row: null, settled: false };

export function useSpotlight(
  stop: { key: string; page: string; target?: string } | undefined,
  ready: boolean,
  cardHeight: number,
): Spotlight {
  const [spot, setSpot] = useState(nothing);
  const { key, page, target } = stop ?? {};
  useEffect(() => {
    if (!key || !page) return;
    const started = performance.now();
    let scrolled: Element | undefined;
    let frame = 0;
    const look = () => {
      const view = { width: innerWidth, height: innerHeight };
      const narrow = view.width < 720;
      const element = ready && target ? anchor(target) : undefined;
      const row = narrow ? undefined : rowOf(page);
      if (element && element !== scrolled) {
        scrolled = element;
        bringIntoView(element, view.height, narrow);
      }
      const room = narrow ? { width: view.width, height: view.height - cardHeight - 24 } : view;
      const next: Spotlight = {
        view,
        main: element ? boxOf(element, room) : null,
        row: row ? boxOf(row, view, 3) : null,
        settled: ready && (!target || Boolean(element) || performance.now() - started > patience),
      };
      setSpot((last) =>
        last.settled === next.settled &&
        last.view.width === view.width &&
        last.view.height === view.height &&
        sameBox(last.main, next.main) &&
        sameBox(last.row, next.row)
          ? last
          : next,
      );
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [key, page, target, ready, cardHeight]);
  return stop ? spot : nothing;
}

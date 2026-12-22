'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { boxOf, layoutOf, sameBox, type Box, type Corner, type Size } from './geometry';

const cover = 110;
const calm = 90;
const patience = 700;
const longest = 2000;
const loading = '[data-slot="skeleton"], [data-slot="skeleton-swap"]:not([data-state="ready"])';

const visible = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) => element.getClientRects().length > 0 && !element.closest('[inert]'),
  );
const anchor = (name: string) => visible(`[data-tour~="${CSS.escape(name)}"]`);
const rowOf = (page: string) =>
  visible(`#workspace-navigation [data-slot="nav-row"][href="/${CSS.escape(page)}"]`);

function bringIntoView(element: Element, card: HTMLElement) {
  const content = document.getElementById('main-content')?.parentElement;
  if (!content?.contains(element)) return;
  const inside = getComputedStyle(content).overflowY !== 'visible';
  const box = element.getBoundingClientRect();
  const dock = card.getBoundingClientRect();
  const frame = inside ? content.getBoundingClientRect() : { top: 0, bottom: innerHeight };
  const end =
    box.right > dock.left ? Math.min(frame.bottom, innerHeight - dock.height) : frame.bottom;
  const free = end - frame.top;
  const room = Math.max(12, (free - box.height) / 2);
  (inside ? content : document.documentElement).scrollTop += box.top - frame.top - room;
}

export type Spotlight = {
  view: Size;
  corner: Corner;
  main: Box | null;
  row: Box | null;
  open: boolean;
  rowOpen: boolean;
};

const nothing: Spotlight = {
  view: { width: 0, height: 0 },
  corner: 'bottom-right',
  main: null,
  row: null,
  open: false,
  rowOpen: false,
};

export function useSpotlight(
  stop: { key: string; page: string; target?: string } | undefined,
  ready: boolean,
  card: RefObject<HTMLDivElement | null>,
): Spotlight {
  const [spot, setSpot] = useState(nothing);
  const arrived = useRef(ready);
  const before = useRef<{ page: string; target?: string; open: boolean }>({
    page: '',
    open: false,
  });
  useEffect(() => {
    arrived.current = ready;
  }, [ready]);
  const { key, page, target } = stop ?? {};
  useEffect(() => {
    if (!key || !page) return;
    const last = before.current;
    const turned = last.page !== page;
    let open = !turned && last.open && last.target === target;
    const steady = open;
    before.current = { page, target, open };
    const began = performance.now();
    let since = 0;
    let still = 0;
    let box: Box | null = null;
    let scrolled: Element | undefined;
    let tall = 0;
    let frame = 0;
    const look = () => {
      frame = requestAnimationFrame(look);
      const now = performance.now();
      const dock = card.current;
      if (!dock) return;
      if (!steady && now - began < cover) {
        setSpot((old) =>
          old.open ? { ...old, open: false, rowOpen: old.rowOpen && !turned } : old,
        );
        return;
      }
      if (arrived.current) since ||= now;
      else since = 0;
      const waited = since ? now - since : 0;
      const element =
        since && target !== undefined
          ? (target && anchor(target)) ||
            (!target || waited > patience ? visible('#main-content') : undefined)
          : undefined;
      const height = element?.getBoundingClientRect().height ?? 0;
      if (element && (element !== scrolled || (!open && Math.abs(height - tall) > 1))) {
        scrolled = element;
        tall = height;
        bringIntoView(element, dock);
      }
      const view = { width: innerWidth, height: innerHeight };
      const size = { width: dock.offsetWidth, height: dock.offsetHeight };
      const { corner, shown } = layoutOf(element ? boxOf(element, view) : null, size, view);
      if (!sameBox(shown, box)) {
        box = shown;
        still = now;
      }
      const loaded = element && box && !element.querySelector(loading) && now - still > calm;
      if (since && (target === undefined || loaded || waited > longest)) open = true;
      before.current.open = open;
      const row = view.width < 720 || (turned && !open) ? undefined : rowOf(page);
      const next: Spotlight = {
        view,
        corner,
        main: open ? box : null,
        row: row ? boxOf(row, view, 3) : null,
        open,
        rowOpen: Boolean(row),
      };
      setSpot((old) =>
        old.open === next.open &&
        old.rowOpen === next.rowOpen &&
        (!open || old.corner === corner) &&
        old.view.width === view.width &&
        old.view.height === view.height &&
        sameBox(old.main, next.main) &&
        sameBox(old.row, next.row)
          ? old
          : { ...next, corner: open ? corner : old.corner },
      );
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [key, page, target, card]);
  return stop ? spot : nothing;
}

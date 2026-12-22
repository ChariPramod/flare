import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { BlockType, Position } from './design';

export type DragSource = { id: string } | { type: BlockType };
export type Dragging = { source: DragSource; x: number; y: number };

const slack = 4;
const edge = 72;
const fastest = 18;

function scrollerOf(element: Element) {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)
      return at;
  return document.scrollingElement!;
}

function edgeSpeed(scroller: Element, y: number) {
  const page = scroller === document.scrollingElement;
  const box = scroller.getBoundingClientRect();
  const top = page ? 0 : box.top;
  const bottom = page ? innerHeight : box.bottom;
  if (y < top + edge) return -Math.min(1, (top + edge - y) / edge) * fastest;
  if (y > bottom - edge) return Math.min(1, (y - bottom + edge) / edge) * fastest;
  return 0;
}

function positionAt(
  canvas: HTMLElement,
  x: number,
  y: number,
  fits: (position: Position) => boolean,
): Position | null {
  const frame = canvas.getBoundingClientRect();
  if (x < frame.left || x > frame.right || y < frame.top || y > frame.bottom) return null;
  const under = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-list]');
  let list: HTMLElement | null | undefined =
    under && canvas.contains(under) ? under : canvas.querySelector<HTMLElement>('[data-list]');
  while (list) {
    const blocks = [...list.children].filter((child) => child.hasAttribute('data-block'));
    const below = blocks.findIndex((block) => {
      const box = block.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    const index = below < 0 ? blocks.length : below;
    const { parent, side } = list.dataset;
    const position: Position = parent
      ? { parent, side: side === '1' ? 1 : 0, index }
      : { parent: null, index };
    if (fits(position)) return position;
    list = list.parentElement?.closest<HTMLElement>('[data-list]');
  }
  return null;
}

export function useBlockDrag({
  canvas,
  fits,
  drop,
}: {
  canvas: RefObject<HTMLElement | null>;
  fits: (source: DragSource, position: Position) => boolean;
  drop: (source: DragSource, position: Position) => void;
}) {
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [dropAt, setDropAt] = useState<Position | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const stop = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ fits, drop });
  useEffect(() => {
    latest.current = { fits, drop };
  });
  useEffect(() => () => stop.current?.(), []);

  const grab = (event: PointerEvent<HTMLElement>, source: DragSource) => {
    if (event.button !== 0 || !event.isPrimary) return;
    stop.current?.();
    moved.current = false;
    const handle = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let x = clientX;
    let y = clientY;
    let frame = 0;
    let active = false;
    let target: Position | null = null;
    let scroller: Element;

    const follow = () => {
      if (ghost.current) ghost.current.style.translate = `${x}px ${y}px`;
    };
    const aim = () => {
      const next = canvas.current
        ? positionAt(canvas.current, x, y, (position) => latest.current.fits(source, position))
        : null;
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      setDropAt(next);
    };
    const tick = () => {
      const speed = edgeSpeed(scroller, y);
      if (speed) scroller.scrollTop += speed;
      follow();
      aim();
      frame = requestAnimationFrame(tick);
    };
    const finish = (commit: boolean) => {
      cancelAnimationFrame(frame);
      controller.abort();
      stop.current = undefined;
      if (!active) return;
      if (commit) aim();
      setDragging(null);
      setDropAt(null);
      if (commit && target) latest.current.drop(source, target);
    };
    stop.current = () => finish(false);

    window.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId !== pointerId) return;
        x = next.clientX;
        y = next.clientY;
        if (active) return follow();
        if (Math.hypot(x - clientX, y - clientY) < slack) return;
        active = true;
        moved.current = true;
        scroller = scrollerOf(canvas.current!);
        if (handle.isConnected) handle.setPointerCapture(pointerId);
        setDragging({ source, x, y });
        frame = requestAnimationFrame(tick);
      },
      options,
    );
    window.addEventListener(
      'pointerup',
      (next) => {
        if (next.pointerId !== pointerId) return;
        x = next.clientX;
        y = next.clientY;
        finish(true);
      },
      options,
    );
    window.addEventListener(
      'pointercancel',
      (next) => next.pointerId === pointerId && finish(false),
      options,
    );
    window.addEventListener(
      'keydown',
      (next) => {
        if (!active || next.key !== 'Escape') return;
        next.preventDefault();
        next.stopPropagation();
        finish(false);
      },
      options,
    );
  };
  const wasDragged = () => {
    const dragged = moved.current;
    moved.current = false;
    return dragged;
  };
  return { dragging, dropAt, ghost, grab, wasDragged };
}

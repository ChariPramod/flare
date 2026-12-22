import { useLayoutEffect, useRef, type RefObject } from 'react';
import { durations, slowFactor, springTiming, useReducedMotion, useSlowMotion } from '../ds/motion';

type Spot = { parent: string; left: number; top: number };

function readSpots(canvas: HTMLElement) {
  const spots = new Map<string, Spot>();
  for (const block of canvas.querySelectorAll<HTMLElement>('[data-block]')) {
    const holder = block.parentElement!.closest<HTMLElement>('[data-block]');
    const from = (holder ?? canvas).getBoundingClientRect();
    const box = block.getBoundingClientRect();
    spots.set(block.dataset.id!, {
      parent: holder?.dataset.id ?? '',
      left: box.left - from.left,
      top: box.top - from.top,
    });
  }
  return spots;
}

export function useGlide(canvas: RefObject<HTMLElement | null>, content: unknown) {
  const before = useRef<Map<string, Spot> | null>(null);
  const reduced = useReducedMotion();
  const factor = useSlowMotion() ? slowFactor : 1;
  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!from || !canvas.current) return;
    const now = readSpots(canvas.current);
    for (const block of canvas.current.querySelectorAll<HTMLElement>('[data-block]')) {
      const spot = now.get(block.dataset.id!)!;
      const old = from.get(block.dataset.id!);
      if (!old || old.parent !== spot.parent) {
        block.animate({ opacity: [0, 1] }, { duration: durations[3] * factor });
        continue;
      }
      const x = old.left - spot.left;
      const y = old.top - spot.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      block.animate({ translate: [`${x}px ${y}px`, '0 0'] }, springTiming('slide', factor));
    }
  }, [canvas, content, factor]);
  return () => {
    const keyboard = document.documentElement.dataset.input === 'keyboard';
    before.current = reduced || keyboard || !canvas.current ? null : readSpots(canvas.current);
  };
}

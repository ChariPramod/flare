import { cubicBezier } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  durations,
  slowFactor,
  springAt,
  springLengths,
  useReducedMotion,
  useSlowMotion,
} from '../motion';
import { resample } from './scale';

export type Draw = 'waiting' | 'drawing' | 'done';
export const staggerFor = (count: number) =>
  Math.min(40, (durations[6] - springLengths.snap) / Math.max(count, 1));
export const barsLength = (count: number) =>
  staggerFor(count) * Math.max(count - 1, 0) + springLengths.snap + durations[2];
export const lineLength = durations[5] * 2;

export function useFactor() {
  return useSlowMotion() ? slowFactor : 1;
}

export function useDraw<T extends Element>(length: number) {
  const ref = useRef<T>(null);
  const factor = useFactor();
  const reduced = useReducedMotion();
  const [draw, setDraw] = useState<Draw>('waiting');
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        setDraw('drawing');
      },
      { threshold: 0.25 },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (draw !== 'drawing') return;
    const timer = setTimeout(() => setDraw('done'), length * factor);
    return () => clearTimeout(timer);
  }, [draw, length, factor]);
  return { ref, draw: reduced ? 'done' : draw };
}

export function useWidth<T extends Element>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current!;
    const read = () => setWidth(Math.round(element.getBoundingClientRect().width));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const easeOut = cubicBezier(0.23, 1, 0.32, 1);

export function useMorph(
  target: number[],
  apply: (values: number[]) => void,
  { enter, resized = 0 }: { enter?: Draw; resized?: number } = {},
) {
  const factor = useFactor();
  const reduced = useReducedMotion();
  const shown = useRef<number[] | null>(null);
  const latest = useRef({ target, apply, enter });
  const lastSize = useRef(resized);
  const waiting = enter === 'waiting' && !reduced;
  const key = target.join();
  useLayoutEffect(() => {
    latest.current = { target, apply, enter };
  });
  useLayoutEffect(() => {
    const goal = latest.current.target;
    const show = (values: number[]) => {
      shown.current = values;
      latest.current.apply(values);
    };
    if (waiting) return show(goal.map(() => 0));
    const sameSize = lastSize.current === resized;
    lastSize.current = resized;
    const from = shown.current && resample(shown.current, goal.length);
    if (!from || reduced || !sameSize || from.every((value, index) => value === goal[index])) {
      return show(goal);
    }
    const entering = latest.current.enter === 'drawing';
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const time = Math.max(0, now - start) / factor;
      const progress = entering
        ? easeOut(Math.min(1, time / durations[6]))
        : springAt('snap', time);
      if (time > (entering ? durations[6] : springLengths.snap * 1.4)) return show(goal);
      show(goal.map((value, index) => from[index]! + (value - from[index]!) * progress));
      frame = requestAnimationFrame(step);
    };
    show(from);
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [key, waiting, reduced, factor, resized]);
}

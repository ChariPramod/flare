'use client';

import { useEffect, useRef, useState } from 'react';
import { loaderStay, loaderWait } from './delayed';

export type ActionState = 'idle' | 'busy' | 'done' | 'failed';

const resultHold = 2000;

const pause = (length: number) => new Promise((resolve) => setTimeout(resolve, length));

export async function trackAction(work: () => unknown, onBusy: () => void, busyDelay = loaderWait) {
  let shownAt: number | undefined;
  const timer = setTimeout(() => {
    shownAt = performance.now();
    onBusy();
  }, busyDelay);
  let result: 'done' | 'failed' = 'done';
  try {
    await work();
  } catch {
    result = 'failed';
  }
  clearTimeout(timer);
  if (shownAt !== undefined) {
    await pause(Math.max(0, loaderStay - (performance.now() - shownAt)));
  }
  return result;
}

export function useAction(
  work: () => unknown,
  {
    doneHold = resultHold,
    busyDelay,
    beforeChange,
  }: { doneHold?: number; busyDelay?: number; beforeChange?: () => void } = {},
) {
  const [state, setState] = useState<ActionState>('idle');
  const running = useRef(false);
  const mounted = useRef(false);
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(back.current);
    };
  }, []);
  const change = (next: ActionState) => {
    if (!mounted.current) return;
    beforeChange?.();
    setState(next);
  };
  const run = async () => {
    if (running.current) return;
    running.current = true;
    clearTimeout(back.current);
    const result = await trackAction(work, () => change('busy'), busyDelay);
    running.current = false;
    change(result);
    if (!mounted.current) return;
    back.current = setTimeout(() => change('idle'), result === 'done' ? doneHold : resultHold);
  };
  return { state, run };
}

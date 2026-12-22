'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { durations, slowFactor, useReducedMotion, useSlowMotion } from './motion';
import styles from './swap.module.css';

export function LabelSwap({ text, kind = 'state' }: { text: string; kind?: 'state' | 'choice' }) {
  const [state, setState] = useState({ text, previous: '', turn: 0 });
  if (text !== state.text) setState({ text, previous: state.text, turn: state.turn + 1 });
  const { previous, turn } = state;
  return (
    <span className={styles.labels} data-kind={kind}>
      <span key={turn} className={turn ? styles.enter : undefined} data-reduced="fade">
        {state.text}
      </span>
      {previous && (
        <span
          key={`previous-${turn}`}
          aria-hidden="true"
          className={styles.leave}
          data-reduced="fade"
          onAnimationEnd={() => setState((now) => ({ ...now, previous: '' }))}
        >
          {previous}
        </span>
      )}
    </span>
  );
}

export function DrawnCheck({ drawn }: { drawn: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={styles.check}
      data-drawn={drawn || undefined}
    >
      <path d="m4 12 5 5L20 6" pathLength={1} />
    </svg>
  );
}

const widthOf = (element: Element) => Number.parseFloat(getComputedStyle(element).width);

export function useWidthGlide() {
  const ref = useRef<HTMLButtonElement>(null);
  const from = useRef<number>(undefined);
  const running = useRef<Animation>(undefined);
  const factor = useSlowMotion() ? slowFactor : 1;
  const reduced = useReducedMotion();
  const holdWidth = useCallback(() => {
    if (ref.current) from.current = widthOf(ref.current);
  }, []);
  useLayoutEffect(() => {
    const element = ref.current;
    const start = from.current;
    from.current = undefined;
    if (!element || start === undefined) return;
    running.current?.cancel();
    const end = widthOf(element);
    if (reduced || Math.abs(end - start) < 0.5) return;
    running.current = element.animate(
      { width: [`${start}px`, `${end}px`] },
      {
        duration: durations[4] * factor,
        easing: getComputedStyle(element).getPropertyValue('--ease-panel').trim(),
      },
    );
  });
  return { ref, holdWidth };
}

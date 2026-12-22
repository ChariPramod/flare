'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import {
  LazyMotion,
  MotionConfig,
  attachSpring,
  cubicBezier,
  motionValue,
  spring as springSolver,
  type FeatureBundle,
} from 'motion/react';
import styles from './motion.module.css';

export type SpringConfig = {
  type: 'spring';
  duration?: number;
  bounce?: number;
  stiffness?: number;
  damping?: number;
  mass?: number;
};
export type SpringName = 'snap' | 'slide' | 'soft' | 'pull';

export const springs: Record<SpringName, SpringConfig> = {
  snap: { type: 'spring', stiffness: 380, damping: 35, mass: 0.75 },
  slide: { type: 'spring', stiffness: 700, damping: 50, mass: 0.8 },
  soft: { type: 'spring', duration: 0.5, bounce: 0.2 },
  pull: { type: 'spring', stiffness: 200, damping: 15, mass: 0.3 },
};
export const durations = { 1: 100, 2: 150, 3: 200, 4: 260, 5: 300, 6: 700, exit: 120 } as const;
export const springLengths: Record<SpringName, number> = {
  slide: 300,
  snap: 380,
  soft: 800,
  pull: 280,
};
export const slowFactor = 5;

export function slowSpring(config: SpringConfig, factor: number): SpringConfig {
  const slowed = { ...config };
  if (config.duration !== undefined) slowed.duration = config.duration * factor;
  if (config.stiffness !== undefined) slowed.stiffness = config.stiffness / factor ** 2;
  if (config.damping !== undefined) slowed.damping = config.damping / factor;
  return slowed;
}

function solverOptions(name: SpringName, factor: number) {
  const { type: _type, duration, ...rest } = slowSpring(springs[name], factor);
  return duration === undefined ? rest : { ...rest, duration: duration * 1000 };
}

export function springAt(name: SpringName, milliseconds: number) {
  return springSolver({ keyframes: [0, 1], ...solverOptions(name, 1) }).next(milliseconds).value;
}

export function springTiming(name: SpringName, factor = 1) {
  const points = Array.from({ length: 40 }, (_, step) =>
    springAt(name, (step / 40) * springLengths[name]).toFixed(4),
  );
  return { duration: springLengths[name] * factor, easing: `linear(${points.join(', ')}, 1)` };
}

const slowChanged = 'flare:motion-changed';
function isSlow() {
  return document.documentElement.dataset.motion === 'slow';
}
function subscribeSlow(notify: () => void) {
  window.addEventListener(slowChanged, notify);
  return () => window.removeEventListener(slowChanged, notify);
}
export function setSlowMotion(slow: boolean) {
  if (slow) document.documentElement.dataset.motion = 'slow';
  else delete document.documentElement.dataset.motion;
  window.dispatchEvent(new Event(slowChanged));
}
export function useSlowMotion() {
  return useSyncExternalStore(subscribeSlow, isSlow, () => false);
}
export function useSprings(): Record<SpringName, SpringConfig> {
  const factor = useSlowMotion() ? slowFactor : 1;
  return {
    snap: slowSpring(springs.snap, factor),
    slide: slowSpring(springs.slide, factor),
    soft: slowSpring(springs.soft, factor),
    pull: slowSpring(springs.pull, factor),
  };
}

function useMedia(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const media = matchMedia(query);
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}
const reducedQuery = '(prefers-reduced-motion: reduce)';
export function useReducedMotion() {
  return useMedia(reducedQuery);
}
const motionFactor = () => (isSlow() ? slowFactor : 1);
const prefersReduced = () => matchMedia(reducedQuery).matches;
const usingKeyboard = () => document.activeElement?.matches(':focus-visible') ?? false;

let deliverFeatures: (features: FeatureBundle) => void;
const features = new Promise<FeatureBundle>((resolve) => {
  deliverFeatures = resolve;
});
const loadFeatures = () => features;
export function useMotionFeatures() {
  useEffect(() => {
    import('./motion-features').then(
      (module) => deliverFeatures(module.default),
      () => undefined,
    );
  }, []);
}

export function MotionProvider({ children }: { children: ReactNode }) {
  const { snap } = useSprings();
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user" transition={snap}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}

type Box = { left: number; top: number; width: number; height: number };
type Slot = { item: HTMLElement; itemBox: Box; box: Box };
const slots = new Map<string, Slot>();

export function carriedBox(box: Box, before: Box, now: Box): Box {
  return {
    left: box.left + now.left - before.left,
    top: box.top + now.top - before.top,
    width: box.width,
    height: box.height,
  };
}

function slideFrom(element: HTMLElement, from: Box, name: SpringName) {
  const to = element.getBoundingClientRect();
  if (!to.width || !to.height || prefersReduced() || usingKeyboard()) return [];
  const x = from.left - to.left;
  const y = from.top - to.top;
  const scaleX = from.width / to.width;
  const scaleY = from.height / to.height;
  const resized = Math.abs(scaleX - 1) > 0.005 || Math.abs(scaleY - 1) > 0.005;
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && !resized) return [];
  const timing = springTiming(name, motionFactor());
  const slide = element.animate(
    {
      transform: [
        `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`,
        'translate(0px, 0px) scale(1, 1)',
      ],
    },
    timing,
  );
  const radius = Math.min(
    Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
    to.width / 2,
    to.height / 2,
  );
  if (!resized || !radius) return [slide];
  const corners = Array.from({ length: 9 }, (_, step) => {
    const at = (scale: number) => radius / (scale + ((1 - scale) * step) / 8);
    return `${at(scaleX)}px / ${at(scaleY)}px`;
  });
  return [slide, element.animate({ borderRadius: corners }, timing)];
}

export function SlidingHighlight({
  group,
  spring = 'slide',
  className = '',
}: {
  group: string;
  spring?: SpringName;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const item = element.parentElement!;
    const previous = slots.get(group);
    const animations = previous
      ? slideFrom(
          element,
          previous.item.isConnected
            ? carriedBox(previous.box, previous.itemBox, previous.item.getBoundingClientRect())
            : previous.box,
          spring,
        )
      : [];
    return () => {
      const slot = {
        item,
        itemBox: item.getBoundingClientRect(),
        box: element.getBoundingClientRect(),
      };
      slots.set(group, slot);
      queueMicrotask(() => {
        if (slots.get(group) === slot) slots.delete(group);
      });
      for (const animation of animations) animation.cancel();
    };
  }, [group, spring]);
  return <span ref={ref} aria-hidden="true" className={`${styles.highlight} ${className}`} />;
}

const formats: Intl.NumberFormat[] = [];
export function formatNumber(value: number, decimals = 0) {
  formats[decimals] ??= new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return formats[decimals].format(value);
}
const easeOut = cubicBezier(0.23, 1, 0.32, 1);
export function countAt(value: number, progress: number, decimals = 0) {
  if (progress >= 1) return formatNumber(value, decimals);
  return formatNumber(Math.abs(value) * easeOut(Math.max(progress, 0)), decimals).replace(
    /^(?=.*[1-9])/,
    value < 0 ? '-' : '',
  );
}

const noSubscription = () => () => undefined;
function useArrivedWithPage() {
  const hydrating = useSyncExternalStore(
    noSubscription,
    () => false,
    () => true,
  );
  return useState(hydrating)[0];
}

function CountUp({
  value,
  decimals,
  onCounted,
}: {
  value: number;
  decimals: number;
  onCounted: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const latest = useRef(value);
  const arrivedWithPage = useArrivedWithPage();
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  useLayoutEffect(() => {
    const element = ref.current;
    const text = element?.firstChild;
    if (arrivedWithPage || !element || !text || prefersReduced()) return onCounted();
    const length = durations[6] * motionFactor();
    const start = performance.now();
    let frame = 0;
    element.style.minWidth = `${element.getBoundingClientRect().width}px`;
    const finish = () => {
      text.nodeValue = countAt(latest.current, 1, decimals);
      element.style.minWidth = '';
    };
    const draw = (now: number) => {
      const progress = (now - start) / length;
      if (progress >= 1) {
        finish();
        return onCounted();
      }
      text.nodeValue = countAt(latest.current, progress, decimals);
      frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
      finish();
    };
  }, [arrivedWithPage, decimals, onCounted]);
  return (
    <span ref={ref} className={styles.count}>
      {formatNumber(value, decimals)}
    </span>
  );
}

export type Glyph = { key: string; char: string; place: number; state?: 'arriving' | 'leaving' };
export function changeGlyphs(glyphs: Glyph[], text: string, turn: number): Glyph[] {
  const current = glyphs.filter(({ state }) => state !== 'leaving');
  const moves = (char: string) => /\d/.test(char);
  const next = [...text].reverse().map((char, place): Glyph => {
    const kept = current.find((glyph) => glyph.place === place);
    if (kept?.char === char) return kept;
    return {
      key: `${turn}-${place}`,
      char,
      place,
      state: turn && moves(char) ? 'arriving' : undefined,
    };
  });
  const left = current
    .filter((glyph) => next[glyph.place] !== glyph && moves(glyph.char))
    .map((glyph): Glyph => ({ ...glyph, state: 'leaving' }));
  return [...next, ...left];
}

function DigitChange({ value, decimals }: { value: number; decimals: number }) {
  const text = formatNumber(value, decimals);
  const [state, setState] = useState(() => ({
    value,
    text,
    widest: text,
    turn: 0,
    direction: 'up',
    glyphs: changeGlyphs([], text, 0),
  }));
  if (value !== state.value || text !== state.text) {
    const turn = state.turn + 1;
    setState({
      value,
      text,
      widest: text.length > state.widest.length ? text : state.widest,
      turn,
      direction: value < state.value ? 'down' : 'up',
      glyphs: changeGlyphs(state.glyphs, text, turn),
    });
  }
  const settle = (key: string) =>
    setState((now) => ({
      ...now,
      glyphs: now.glyphs
        .filter((glyph) => glyph.key !== key || glyph.state !== 'leaving')
        .map((glyph) => (glyph.key === key ? { ...glyph, state: undefined } : glyph)),
    }));
  const places = Math.max(...state.glyphs.map(({ place }) => place)) + 1;
  return (
    <span className={styles.change} data-direction={state.direction} data-widest={state.widest}>
      <span className="visually-hidden">{state.text}</span>
      <span className={styles.glyphs} aria-hidden="true">
        {Array.from({ length: places }, (_, index) => places - 1 - index).map((place) => (
          <span key={place}>
            {state.glyphs
              .filter((glyph) => glyph.place === place)
              .map((glyph) => (
                <span
                  key={glyph.key}
                  data-char={glyph.char}
                  data-state={glyph.state}
                  onTransitionEnd={glyph.state ? () => settle(glyph.key) : undefined}
                />
              ))}
          </span>
        ))}
      </span>
    </span>
  );
}

export function AnimatedNumber({
  value,
  decimals = 0,
  unit,
  motion = 'count',
  className = '',
  unitClassName = '',
}: {
  value: number;
  decimals?: number;
  unit?: ReactNode;
  motion?: 'count' | 'change';
  className?: string;
  unitClassName?: string;
}) {
  const [counting, setCounting] = useState(motion === 'count');
  const stopCounting = useCallback(() => setCounting(false), []);
  return (
    <span className={`${styles.number} ${className}`}>
      {counting ? (
        <CountUp value={value} decimals={decimals} onCounted={stopCounting} />
      ) : (
        <DigitChange value={value} decimals={decimals} />
      )}
      {unit !== undefined && <span className={unitClassName}>{unit}</span>}
    </span>
  );
}

export function IconSwap({
  active,
  icon,
  activeIcon,
}: {
  active: boolean;
  icon: ReactNode;
  activeIcon: ReactNode;
}) {
  return (
    <span className={styles.swap} aria-hidden="true">
      <span data-icon-layer data-shown={!active || undefined}>
        {icon}
      </span>
      <span data-icon-layer data-shown={active || undefined}>
        {activeIcon}
      </span>
    </span>
  );
}

export const magnet = { zone: 16, strength: 0.2, x: 6, y: 4, label: 2 } as const;
const limit = (value: number, most: number) => Math.max(-most, Math.min(most, value));
export function magneticPull(
  dx: number,
  dy: number,
  width: number,
  height: number,
  pressed = false,
) {
  const outside = Math.max(Math.abs(dx) - width / 2, Math.abs(dy) - height / 2, 0);
  if (outside >= magnet.zone || (pressed && outside > 0)) return null;
  const strength = magnet.strength * (1 - outside / magnet.zone);
  return { x: limit(dx * strength, magnet.x), y: limit(dy * strength, magnet.y) };
}

export function Magnetic({
  children,
  disabled = false,
  className = '',
}: {
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const slow = useSlowMotion();
  const reduced = useReducedMotion();
  const pointer = useMedia('(hover: hover) and (pointer: fine)');
  const enabled = pointer && !reduced && !disabled;
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const label = element.querySelector<HTMLElement>('[data-magnetic-label]');
    const options = solverOptions('pull', slow ? slowFactor : 1);
    const axes = [0, 1].map(() => ({ target: motionValue(0), value: motionValue(0) }));
    const [x, y] = axes as [(typeof axes)[0], (typeof axes)[0]];
    let rest: DOMRect | undefined;
    const pullTo = (to: { x: number; y: number }) => {
      x.target.set(to.x);
      y.target.set(to.y);
    };
    const release = () => pullTo({ x: 0, y: 0 });
    const forget = () => {
      rest = undefined;
      release();
    };
    const atRest = () =>
      axes.every(({ target, value }) => target.get() === 0 && Math.abs(value.get()) < 0.01);
    const write = () => {
      const [left, top] = [x.value.get(), y.value.get()];
      const extra = magnet.label / magnet.x;
      element.style.transform = `translate(${left}px, ${top}px)`;
      if (label) label.style.transform = `translate(${left * extra}px, ${top * extra}px)`;
    };
    const follow = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (atRest()) rest = element.getBoundingClientRect();
      if (!rest) return;
      const pull = magneticPull(
        event.clientX - rest.left - rest.width / 2,
        event.clientY - rest.top - rest.height / 2,
        rest.width,
        rest.height,
        event.buttons !== 0,
      );
      if (pull) pullTo(pull);
      else release();
    };
    const stops = axes.flatMap(({ value, target }) => [
      attachSpring(value, target, options),
      value.on('change', write),
    ]);
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener('pointermove', follow, { passive: true, signal });
    window.addEventListener('scroll', forget, { passive: true, capture: true, signal });
    window.addEventListener('resize', forget, { signal });
    window.addEventListener('blur', release, { signal });
    element.addEventListener('focusout', release, { signal });
    document.documentElement.addEventListener('pointerleave', release, { signal });
    return () => {
      listening.abort();
      for (const stop of stops) stop();
      element.style.transform = '';
      if (label) label.style.transform = '';
    };
  }, [enabled, slow]);
  return (
    <span ref={ref} className={`${styles.magnetic} ${className}`}>
      {children}
    </span>
  );
}

const staggerLimit = 8;
export function Stagger({
  as: Tag = 'div',
  gap = 30,
  className = '',
  style,
  children,
  ...rest
}: { as?: ElementType; gap?: number } & HTMLAttributes<HTMLElement>) {
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const length = (gap * (staggerLimit - 1) + durations[3]) * motionFactor();
    const timer = setTimeout(() => setEntering(false), length + 50);
    return () => clearTimeout(timer);
  }, [gap]);
  return (
    <Tag
      {...rest}
      className={entering ? `${styles.stagger} ${className}` : className}
      data-reduced="fade"
      style={{ ...style, '--stagger-gap': `${gap}ms` } as CSSProperties}
    >
      {children}
    </Tag>
  );
}

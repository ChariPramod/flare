'use client';

import {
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
  snap: { type: 'spring', duration: 0.3, bounce: 0 },
  slide: { type: 'spring', duration: 0.4, bounce: 0.15 },
  soft: { type: 'spring', duration: 0.5, bounce: 0.2 },
  pull: { type: 'spring', stiffness: 150, damping: 15, mass: 0.1 },
};
export const durations = { 1: 100, 2: 160, 3: 200, 4: 280, 5: 400, 6: 700 } as const;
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
  const text = springSolver({ keyframes: [0, 1], ...solverOptions(name, factor) }).toString();
  const split = text.indexOf(' ');
  return { duration: Number.parseFloat(text), easing: text.slice(split + 1) };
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

function CountUp({ value, decimals }: { value: number; decimals: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const latest = useRef(value);
  const arrivedWithPage = useArrivedWithPage();
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  useLayoutEffect(() => {
    const element = ref.current;
    const text = element?.firstChild;
    if (arrivedWithPage || !element || !text || prefersReduced()) return;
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
      if (progress >= 1) return finish();
      text.nodeValue = countAt(latest.current, progress, decimals);
      frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
      finish();
    };
  }, [arrivedWithPage, decimals]);
  return (
    <span ref={ref} className={styles.count}>
      {formatNumber(value, decimals)}
    </span>
  );
}

function SlideChange({ text }: { text: string }) {
  const [state, setState] = useState({ text, previous: '', turn: 0 });
  if (text !== state.text) setState({ text, previous: state.text, turn: state.turn + 1 });
  const { previous, turn } = state;
  return (
    <span className={styles.change}>
      <span key={turn} className={turn ? styles.changeIn : undefined} data-reduced="fade">
        {state.text}
      </span>
      {previous && (
        <span
          key={`previous-${turn}`}
          aria-hidden="true"
          className={styles.changeOut}
          data-reduced="fade"
          onAnimationEnd={() => setState((now) => ({ ...now, previous: '' }))}
        >
          {previous}
        </span>
      )}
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
  return (
    <span className={`${styles.number} ${className}`}>
      {motion === 'count' ? (
        <CountUp value={value} decimals={decimals} />
      ) : (
        <SlideChange text={formatNumber(value, decimals)} />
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

export const magnet = { reach: 1.5, pull: 6, label: 3 } as const;
export function magneticPull(dx: number, dy: number, width: number, height: number) {
  const x = dx / ((width * magnet.reach) / 2);
  const y = dy / ((height * magnet.reach) / 2);
  if (Math.abs(x) > 1 || Math.abs(y) > 1) return null;
  const strength = magnet.pull / Math.max(1, Math.hypot(x, y));
  return { x: x * strength, y: y * strength };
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
    const axes = [0, 1].map(() => ({ target: motionValue(0), value: motionValue(0) }));
    const [x, y] = axes as [(typeof axes)[0], (typeof axes)[0]];
    let mode: SpringName | undefined;
    let detach: (() => void)[] = [];
    const steer = (name: SpringName, to: { x: number; y: number }) => {
      if (mode !== name) {
        for (const stop of detach) stop();
        const options = solverOptions(name, slow ? slowFactor : 1);
        detach = axes.map(({ value, target }) => attachSpring(value, target, options));
        mode = name;
      }
      x.target.set(to.x);
      y.target.set(to.y);
    };
    const write = () => {
      const [left, top] = [x.value.get(), y.value.get()];
      const extra = magnet.label / magnet.pull;
      element.style.transform = `translate(${left}px, ${top}px)`;
      if (label) label.style.transform = `translate(${left * extra}px, ${top * extra}px)`;
    };
    const release = () => {
      if (mode === 'pull') steer('soft', { x: 0, y: 0 });
    };
    const follow = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const box = element.getBoundingClientRect();
      const pull = magneticPull(
        event.clientX - (box.left - x.value.get() + box.width / 2),
        event.clientY - (box.top - y.value.get() + box.height / 2),
        box.width,
        box.height,
      );
      if (pull) steer('pull', pull);
      else release();
    };
    const writers = axes.map(({ value }) => value.on('change', write));
    window.addEventListener('pointermove', follow, { passive: true });
    document.documentElement.addEventListener('pointerleave', release);
    return () => {
      window.removeEventListener('pointermove', follow);
      document.documentElement.removeEventListener('pointerleave', release);
      for (const stop of [...writers, ...detach]) stop();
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
  gap = 40,
  className = '',
  style,
  children,
  ...rest
}: { as?: ElementType; gap?: number } & HTMLAttributes<HTMLElement>) {
  const [entering, setEntering] = useState(true);
  const step = Math.min(60, Math.max(30, gap));
  useEffect(() => {
    const length = (step * (staggerLimit - 1) + durations[3]) * motionFactor();
    const timer = setTimeout(() => setEntering(false), length + 50);
    return () => clearTimeout(timer);
  }, [step]);
  return (
    <Tag
      {...rest}
      className={entering ? `${styles.stagger} ${className}` : className}
      data-reduced="fade"
      style={{ ...style, '--stagger-gap': `${step}ms` } as CSSProperties}
    >
      {children}
    </Tag>
  );
}

'use client';

import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { AnimatePresence, animate, useMotionValue } from 'motion/react';
import * as m from 'motion/react-m';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton } from './button';
import {
  IconSwap,
  durations,
  slowFactor,
  useMotionFeatures,
  useReducedMotion,
  useSlowMotion,
  useSprings,
} from './motion';
import { Spinner } from './spinner';
import { LabelSwap } from './swap';
import {
  easePanel,
  easeSoft,
  rise,
  stackHeight,
  stackPlaces,
  visibleToasts,
  type Place,
} from './toast-stack';
import {
  toast,
  toastStore,
  type ToastContent,
  type ToastKind,
  type ToastRecord,
} from './toast-store';
import styles from './toast.module.css';

export { toast } from './toast-store';
export type {
  ToastAction,
  ToastContent,
  ToastKind,
  ToastMessage,
  ToastOptions,
} from './toast-store';

const swipeDistance = 80;
const swipeSpeed = 500;
const leastLeft = 1000;
const arriving: number = durations[5];

const icons = { success: CircleCheck, error: CircleAlert, info: Info };

function KindIcon({ kind, settles }: { kind: ToastKind; settles: boolean }) {
  const Icon = icons[kind as keyof typeof icons] ?? CircleCheck;
  if (!settles) return kind === 'neutral' ? null : <Icon size={18} />;
  return (
    <IconSwap
      active={kind !== 'loading'}
      icon={<Spinner size={16} label={null} />}
      activeIcon={<Icon size={18} />}
    />
  );
}

export type ToastCardProps = Omit<ComponentProps<'div'>, 'title' | 'children'> &
  ToastContent & {
    kind?: ToastKind;
    settles?: boolean;
    turn?: number;
    onClose?: () => void;
    onAction?: () => void;
  };

export function ToastCard({
  kind = 'neutral',
  title,
  description,
  action,
  settles = kind === 'loading',
  turn = 0,
  onClose,
  onAction,
  className = '',
  ...rest
}: ToastCardProps) {
  const button = action && (
    <Button
      size="xs"
      variant="outline"
      className={styles.action}
      onClick={() => {
        action.onClick();
        onAction?.();
      }}
    >
      {action.label}
    </Button>
  );
  return (
    <div {...rest} data-slot="toast" data-kind={kind} className={`${styles.card} ${className}`}>
      {(kind !== 'neutral' || settles) && (
        <span data-slot="toast-icon" className={styles.icon} aria-hidden="true">
          <KindIcon kind={kind} settles={settles} />
        </span>
      )}
      <div className={styles.text}>
        <p data-slot="toast-title" className={styles.title}>
          {settles ? <LabelSwap text={title} /> : title}
        </p>
        {description && (
          <p
            key={turn}
            data-slot="toast-description"
            data-changed={turn > 0 || undefined}
            className={styles.description}
          >
            {description}
          </p>
        )}
        {description && button}
      </div>
      {!description && button}
      {onClose && (
        <IconButton label="Dismiss" size="xs" className={styles.close} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
};
const useTabHidden = () =>
  useSyncExternalStore(
    subscribeVisibility,
    () => document.hidden,
    () => false,
  );

const noSubscription = () => () => undefined;
const useMounted = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

function useCountdown({ id, turn, duration }: ToastRecord, running: boolean) {
  const clock = useRef({ turn, left: duration });
  useEffect(() => {
    if (clock.current.turn !== turn) clock.current = { turn, left: duration };
    if (!running || duration === Infinity) return;
    const started = performance.now();
    const timer = setTimeout(() => toast.dismiss(id), clock.current.left);
    return () => {
      clearTimeout(timer);
      const left = clock.current.left - (performance.now() - started);
      clock.current.left = Math.max(leastLeft, left);
    };
  }, [id, turn, duration, running]);
}

function ToastItem({
  record,
  place,
  index,
  expanded,
  paused,
  onHeight,
  onDragging,
}: {
  record: ToastRecord;
  place: Place;
  index: number;
  expanded: boolean;
  paused: boolean;
  onHeight: (id: string, height: number) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const { id, kind, title, description, action, settles, turn } = record;
  const content = useRef<HTMLDivElement>(null);
  const side = useRef(0);
  const x = useMotionValue(0);
  const [height, setHeight] = useState<number>();
  const [spread, setSpread] = useState({ expanded, index, length: arriving });
  if (spread.expanded !== expanded || spread.index !== index) {
    setSpread({ expanded, index, length: spread.index === index ? durations[4] : arriving });
  }
  const factor = useSlowMotion() ? slowFactor : 1;
  const reduced = useReducedMotion();
  const { soft } = useSprings();
  const front = index === 0;
  const reachable = front || (expanded && index < visibleToasts);
  useCountdown(record, front && !paused);

  useLayoutEffect(() => {
    const element = content.current!;
    const measure = () => {
      setHeight(element.offsetHeight);
      onHeight(id, element.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, onHeight]);

  const seconds = (length: number) => (length * factor) / 1000;
  const close = () => toast.dismiss(id);
  return (
    <m.li
      tabIndex={0}
      inert={!reachable}
      data-toast={id}
      data-tucked={(!front && !expanded) || undefined}
      className={styles.item}
      style={{ x, height, zIndex: visibleToasts - Math.min(index, visibleToasts) }}
      initial={{ opacity: 0, y: reduced ? 0 : rise }}
      animate={{
        ...place,
        transition: { duration: seconds(reduced ? durations[2] : spread.length), ease: easePanel },
      }}
      variants={{
        gone: () => {
          const transition = { duration: seconds(durations[2]), ease: easeSoft };
          if (reduced || (!front && !expanded)) return { opacity: 0, transition };
          if (!side.current) return { opacity: 0, y: place.y + rise / 2, transition };
          return { opacity: 0, x: side.current * content.current!.offsetWidth, transition };
        },
      }}
      exit="gone"
      drag={reachable ? 'x' : false}
      dragMomentum={false}
      onDragStart={() => onDragging(true)}
      onDragEnd={(_, { offset, velocity }) => {
        onDragging(false);
        const far = Math.abs(offset.x) > swipeDistance;
        const flick = Math.abs(velocity.x) > swipeSpeed && offset.x * velocity.x > 0;
        if (far || flick) {
          side.current = Math.sign(offset.x);
          close();
        } else if (reduced) x.set(0);
        else animate(x, 0, soft);
      }}
    >
      <div ref={content}>
        <ToastCard
          kind={kind}
          title={title}
          description={description}
          action={action}
          settles={settles}
          turn={turn}
          onClose={close}
          onAction={close}
        />
      </div>
    </m.li>
  );
}

function Announcements({ toasts }: { toasts: ToastRecord[] }) {
  return toasts.map(({ id, turn, title, description }) => (
    <p key={`${id}-${turn}`}>{description ? `${title}. ${description}` : title}</p>
  ));
}

const still = { hovered: false, focused: false, dragging: false };

export function Toaster() {
  useMotionFeatures();
  const mounted = useMounted();
  const toasts = useSyncExternalStore(toastStore.subscribe, toastStore.read, toastStore.read);
  const hidden = useTabHidden();
  const list = useRef<HTMLOListElement>(null);
  const cameFrom = useRef<HTMLElement>(null);
  const [held, setHeld] = useState(still);
  const [heights, setHeights] = useState<Record<string, number>>({});
  if (!toasts.length && held !== still) setHeld(still);

  const hold = useCallback(
    (change: Partial<typeof still>) => setHeld((now) => ({ ...now, ...change })),
    [],
  );
  const onHeight = useCallback(
    (id: string, height: number) =>
      setHeights((now) => (now[id] === height ? now : { ...now, [id]: height })),
    [],
  );
  const onDragging = useCallback((dragging: boolean) => hold({ dragging }), [hold]);

  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      const item = list.current?.querySelector<HTMLElement>('[data-toast]:not([inert])');
      if (!event.altKey || event.code !== 'KeyT' || !item) return;
      event.preventDefault();
      item.focus();
    };
    const tapElsewhere = (event: PointerEvent) => {
      if (event.pointerType === 'touch' && !list.current?.contains(event.target as Node)) {
        hold({ hovered: false });
      }
    };
    const inToast = (target: EventTarget | null) =>
      target instanceof Node && Boolean(list.current?.contains(target));
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !inToast(event.target)) return;
      const item = (event.target as Element).closest<HTMLElement>('[data-toast]');
      if (!item) return;
      event.stopPropagation();
      toast.dismiss(item.dataset.toast);
    };
    const keepApart = (event: Event) => {
      const { relatedTarget = null } = event as FocusEvent;
      if (inToast(event.target) || (event.type === 'focusout' && inToast(relatedTarget))) {
        event.stopPropagation();
      }
    };
    const { body } = document;
    const apart = ['pointerdown', 'focusin', 'focusout'];
    for (const type of apart) body.addEventListener(type, keepApart);
    window.addEventListener('keydown', escape, true);
    document.addEventListener('keydown', jump);
    document.addEventListener('pointerdown', tapElsewhere);
    return () => {
      for (const type of apart) body.removeEventListener(type, keepApart);
      window.removeEventListener('keydown', escape, true);
      document.removeEventListener('keydown', jump);
      document.removeEventListener('pointerdown', tapElsewhere);
    };
  }, [hold]);

  useLayoutEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    const item = active?.closest<HTMLElement>('[data-toast]');
    if (!item || toasts.some(({ id }) => id === item.dataset.toast)) return;
    const next =
      toasts[0] && list.current?.querySelector<HTMLElement>(`[data-toast="${toasts[0].id}"]`);
    if (next) next.focus();
    else if (cameFrom.current?.isConnected) cameFrom.current.focus({ preventScroll: true });
    else active?.blur();
  }, [toasts]);

  if (!mounted) return null;
  const expanded = held.hovered || held.focused || held.dragging;
  const sizes = toasts.map(({ id }) => heights[id] ?? 0);
  const places = stackPlaces(sizes, expanded);
  return createPortal(
    <>
      <section
        aria-label="Notifications"
        aria-live="off"
        aria-keyshortcuts="Alt+T"
        data-slot="toaster"
        data-state={expanded ? 'expanded' : 'stacked'}
        className={styles.region}
      >
        <ol
          ref={list}
          className={styles.list}
          style={{ height: stackHeight(sizes, expanded) }}
          onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') hold({ hovered: true });
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'touch') hold({ hovered: false });
          }}
          onPointerDown={(event) => {
            if (event.pointerType === 'touch') hold({ hovered: true });
          }}
          onFocus={(event) => {
            const from = event.relatedTarget as HTMLElement | null;
            if (!event.currentTarget.contains(from)) cameFrom.current = from;
            if (event.target.matches(':focus-visible')) hold({ focused: true });
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) hold({ focused: false });
          }}
        >
          <AnimatePresence>
            {toasts.map((record, index) => (
              <ToastItem
                key={record.id}
                record={record}
                index={index}
                place={places[index]!}
                expanded={expanded}
                paused={expanded || hidden}
                onHeight={onHeight}
                onDragging={onDragging}
              />
            ))}
          </AnimatePresence>
        </ol>
      </section>
      <div role="status" aria-live="polite" aria-atomic="false" className="visually-hidden">
        <Announcements toasts={toasts.filter(({ kind }) => kind !== 'error')} />
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="false" className="visually-hidden">
        <Announcements toasts={toasts.filter(({ kind }) => kind === 'error')} />
      </div>
    </>,
    document.body,
  );
}

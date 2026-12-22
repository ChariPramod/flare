'use client';

import * as Radix from '@radix-ui/react-dialog';
import {
  animate,
  motionValue,
  useDragControls,
  useTransform,
  type MotionValue,
  type PanInfo,
} from 'motion/react';
import * as m from 'motion/react-m';
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { DialogBody, DialogFooter, DialogHeader } from './dialog';
import { dragShade, shouldDismiss } from './drag-dismiss';
import { useMotionFeatures, useReducedMotion, useSprings } from './motion';
import { useReturnFocus } from './overlay-focus';
import styles from './drawer.module.css';

export type DrawerSide = 'right' | 'left' | 'bottom';

type DrawerState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  offset: MotionValue<number>;
  size: RefObject<number>;
};
const DrawerContext = createContext<DrawerState | null>(null);

export function Drawer({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [inner, setInner] = useState(defaultOpen);
  const [offset] = useState(() => motionValue(0));
  const size = useRef(0);
  const shown = open ?? inner;
  const setOpen = (next: boolean) => {
    setInner(next);
    onOpenChange?.(next);
  };
  return (
    <DrawerContext value={{ open: shown, setOpen, offset, size }}>
      <Radix.Root open={shown} onOpenChange={setOpen}>
        {children}
      </Radix.Root>
    </DrawerContext>
  );
}

export const DrawerTrigger = Radix.Trigger;
export const DrawerClose = Radix.Close;
export function DrawerHeader(props: ComponentProps<typeof DialogHeader>) {
  return <DialogHeader closeVariant="secondary" {...props} />;
}
export const DrawerFooter = DialogFooter;

export function DrawerBody(props: ComponentProps<typeof DialogBody>) {
  return <DialogBody {...props} frameClassName={styles.fill} />;
}

export function DrawerHandle() {
  return <span data-slot="drawer-handle" aria-hidden="true" className={styles.handle} />;
}

export function DrawerContent({
  side = 'right',
  className = '',
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...rest
}: Omit<ComponentProps<typeof Radix.Content>, 'asChild'> & { side?: DrawerSide }) {
  const { open, setOpen, offset, size } = use(DrawerContext)!;
  useMotionFeatures();
  const { soft } = useSprings();
  const reduced = useReducedMotion();
  const controls = useDragControls();
  const focus = useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus });
  const axis = side === 'bottom' ? 'y' : 'x';
  const sign = side === 'left' ? -1 : 1;
  const shade = useTransform(offset, (value) => dragShade(value * sign, size.current));
  const settle = (velocity = 0) => {
    if (reduced) offset.set(0);
    else animate(offset, 0, { ...soft, velocity });
  };
  const shown = useRef(false);
  useEffect(() => {
    if (open && !shown.current && offset.get() !== 0) settle();
    shown.current = open;
  });
  useEffect(() => () => offset.set(0), [offset]);
  const start = (event: PointerEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (event.pointerType !== 'touch' || !open) return;
    if (target.closest('input, textarea, select, [contenteditable]')) return;
    if (side === 'bottom' && target.closest('[data-scrollable]')) return;
    const box = event.currentTarget.getBoundingClientRect();
    size.current = axis === 'x' ? box.width : box.height;
    controls.start(event);
  };
  const end = (_event: unknown, { offset: moved, velocity }: PanInfo) => {
    if (shouldDismiss(moved[axis] * sign, velocity[axis] * sign, size.current)) setOpen(false);
    else settle(velocity[axis]);
  };
  const inward = side === 'left' ? 'right' : side === 'right' ? 'left' : 'top';
  return (
    <Radix.Portal>
      <Radix.Overlay data-slot="drawer-scrim" data-reduced="fade" className={styles.scrim}>
        <m.div className={styles.shade} style={{ opacity: shade }} />
      </Radix.Overlay>
      <Radix.Content {...rest} {...focus} asChild>
        <m.div
          data-slot="drawer"
          data-side={side}
          data-reduced="fade"
          className={`${styles.drawer} ${className}`}
          drag={axis}
          dragListener={false}
          dragControls={controls}
          dragDirectionLock
          dragConstraints={{ [inward]: 0 }}
          dragElastic={{ [inward]: 0.06 }}
          dragMomentum={false}
          style={axis === 'x' ? { x: offset } : { y: offset }}
          onPointerDown={start}
          onDragEnd={end}
        >
          {side === 'bottom' && <DrawerHandle />}
          {children}
        </m.div>
      </Radix.Content>
    </Radix.Portal>
  );
}

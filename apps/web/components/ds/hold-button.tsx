'use client';

import { RotateCcw } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { ButtonBase, type ButtonProps } from './button';
import { slowFactor, useReducedMotion, useSlowMotion } from './motion';
import { Spinner } from './spinner';
import { DrawnCheck } from './swap';
import { useAction, type ActionState } from './use-action';
import styles from './hold-button.module.css';

const holdLength = 1500;
const keyboardLength = 300;
const drainLength = 200;
const confirmedHold = 900;

export type HoldButtonProps = Omit<
  ButtonProps,
  'children' | 'href' | 'loading' | 'leading' | 'trailing' | 'shortcut' | 'onClick' | 'ref'
> & {
  label: string;
  busyLabel: string;
  doneLabel: string;
  failedLabel?: string;
  holdingLabel?: string;
  icon?: ReactNode;
  onConfirm: () => unknown;
  state?: ActionState;
  progress?: number;
};

export function HoldButton({
  label,
  busyLabel,
  doneLabel,
  failedLabel = 'Try again',
  holdingLabel = 'Keep holding',
  icon,
  onConfirm,
  state: shownState,
  progress = 0,
  variant = 'danger',
  disabled = false,
  block,
  className = '',
  ...rest
}: HoldButtonProps) {
  const fill = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation>(undefined);
  const filling = useRef(false);
  const [locked, setLocked] = useState(false);
  const [pressed, setPressed] = useState(progress > 0);
  const factor = useSlowMotion() ? slowFactor : 1;
  const reduced = useReducedMotion();
  const hint = useId();

  const play = (length: number, forward: boolean) => {
    const current = animation.current;
    if (!current) return;
    filling.current = forward;
    setPressed(forward);
    const at = Number(current.currentTime ?? 0);
    if (!forward && at <= 0) return current.pause();
    current.playbackRate = (forward ? holdLength : -at) / (length * factor);
    current.play();
  };
  const drain = () => play(drainLength, false);

  const action = useAction(onConfirm, { doneHold: confirmedHold, busyDelay: 0 });
  const state = shownState ?? action.state;
  const finish = useRef<() => void>(undefined);
  useEffect(() => {
    finish.current = () => {
      if (!filling.current) return;
      filling.current = false;
      setLocked(true);
      void action.run();
    };
  });
  useEffect(() => {
    const keyframes = reduced
      ? { clipPath: ['inset(0)', 'inset(0)'], opacity: [0, 1] }
      : { clipPath: ['inset(0 100% 0 0)', 'inset(0 0% 0 0)'] };
    const current = fill.current!.animate(keyframes, { duration: holdLength, fill: 'both' });
    current.pause();
    current.currentTime = progress * holdLength;
    current.onfinish = () => finish.current?.();
    animation.current = current;
    return () => current.cancel();
  }, [progress, reduced]);

  const before = useRef(state);
  useEffect(() => {
    if (state === 'failed' || (state === 'idle' && before.current === 'done')) {
      drain();
      setLocked(false);
    }
    before.current = state;
  }, [state]);

  const release = () => {
    if (filling.current) drain();
  };
  const press = (event: PointerEvent) => {
    if (event.button === 0 && !locked && !disabled) play(holdLength, true);
  };
  const activate = (event: MouseEvent) => {
    if (event.detail === 0 && !locked && !filling.current) play(keyboardLength, true);
  };
  const face = pressed && (state === 'idle' || state === 'failed') ? 'holding' : state;
  const faces: [ActionState | 'holding', string, ReactNode][] = [
    ['idle', label, icon],
    ['holding', holdingLabel, icon],
    ['busy', '', state === 'busy' && <Spinner size={16} label={null} />],
    ['done', doneLabel, <DrawnCheck key="check" drawn={state === 'done'} />],
    ['failed', failedLabel, <RotateCcw key="retry" size={16} />],
  ];
  return (
    <>
      <ButtonBase
        data-slot="hold-button"
        {...rest}
        variant={variant}
        disabled={disabled}
        data-state={state}
        data-block={block || undefined}
        data-leading={icon ? '' : undefined}
        aria-busy={state === 'busy' || undefined}
        aria-disabled={locked || undefined}
        aria-describedby={hint}
        className={`${styles.root} ${className}`}
        onPointerDown={press}
        onPointerUp={release}
        onPointerLeave={release}
        onPointerCancel={release}
        onContextMenu={(event) => event.preventDefault()}
        onClick={activate}
      >
        <span ref={fill} className={styles.fill} aria-hidden="true" />
        <span className={styles.labels}>
          {faces.map(([name, text, picture]) => (
            <span key={name} data-shown={name === face || undefined} aria-hidden={name !== face}>
              {picture}
              {text}
            </span>
          ))}
        </span>
      </ButtonBase>
      <span id={hint} hidden>
        Press and hold, or press Enter, to confirm.
      </span>
      <span role="status" className="visually-hidden">
        {{ idle: '', busy: busyLabel, done: doneLabel, failed: failedLabel }[state]}
      </span>
    </>
  );
}

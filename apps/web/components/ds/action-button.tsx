'use client';

import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ButtonBase, type ButtonProps } from './button';
import { IconSwap } from './motion';
import { Spinner } from './spinner';
import { DrawnCheck, LabelSwap, useWidthGlide } from './swap';
import { useAction, type ActionState } from './use-action';
import styles from './action-button.module.css';

export function StatusIcon({ state, icon }: { state: ActionState; icon: ReactNode }) {
  const [last, setLast] = useState<ActionState>(state);
  if (state !== 'idle' && state !== last) setLast(state);
  const settled = last === 'done' || last === 'failed';
  return (
    <IconSwap
      active={state !== 'idle'}
      icon={icon}
      activeIcon={
        <IconSwap
          active={settled}
          icon={last === 'busy' && <Spinner size={16} label={null} />}
          activeIcon={last === 'failed' ? <X size={16} /> : <DrawnCheck drawn={state === 'done'} />}
        />
      }
    />
  );
}

export type ActionButtonProps = Omit<
  ButtonProps,
  'children' | 'href' | 'loading' | 'leading' | 'trailing' | 'shortcut' | 'onClick' | 'ref'
> & {
  label: string;
  busyLabel: string;
  doneLabel: string;
  failedLabel: string;
  icon?: ReactNode;
  onAction: () => unknown;
  state?: ActionState;
};

export function ActionButton({
  label,
  busyLabel,
  doneLabel,
  failedLabel,
  icon,
  onAction,
  state: shownState,
  block,
  className = '',
  ...rest
}: ActionButtonProps) {
  const { ref, holdWidth } = useWidthGlide();
  const action = useAction(onAction, { beforeChange: holdWidth });
  const state = shownState ?? action.state;
  const text = { idle: label, busy: busyLabel, done: doneLabel, failed: failedLabel }[state];
  return (
    <>
      <ButtonBase
        data-slot="action-button"
        {...rest}
        ref={ref}
        data-state={state}
        data-block={block || undefined}
        data-leading={icon || state !== 'idle' ? '' : undefined}
        aria-busy={state === 'busy' || undefined}
        aria-disabled={state === 'busy' || undefined}
        className={`${styles.root} ${className}`}
        onClick={action.run}
      >
        <span className={styles.content}>
          <span className={styles.icon} data-empty={(!icon && state === 'idle') || undefined}>
            <StatusIcon state={state} icon={icon} />
          </span>
          <LabelSwap text={text} />
        </span>
      </ButtonBase>
      <span role="status" className="visually-hidden">
        {state === 'idle' ? '' : text}
      </span>
    </>
  );
}

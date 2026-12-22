'use client';

import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { createAutoSave, type SaveReport, type SaveState } from './auto-save';
import { useDelayed } from './delayed';
import { Spinner } from './spinner';
import styles from './save-status.module.css';
import { TextLink } from './text-link';

export function useAutoSave<T>(save: (value: T) => unknown, wait?: number) {
  const [report, setReport] = useState<SaveReport>({ state: 'idle' });
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  const [auto] = useState(() =>
    createAutoSave<T>((value) => latest.current(value), setReport, wait),
  );
  useEffect(() => () => void auto.flush(), [auto]);
  return { ...report, change: auto.change, retry: auto.flush };
}

export type SaveStatusProps = Omit<ComponentProps<'span'>, 'children'> & {
  state: SaveState;
  time?: string;
  onRetry?: () => void;
};

export function SaveStatus({ state, time, onRetry, className = '', ...rest }: SaveStatusProps) {
  const waiting = useDelayed(state === 'saving');
  const [settled, setSettled] = useState<SaveState>(state === 'saving' ? 'idle' : state);
  if (state !== 'saving' && state !== settled) setSettled(state);
  const shown = waiting ? 'saving' : settled;
  const layer = (name: SaveState) => ({
    'data-shown': shown === name || undefined,
    inert: shown !== name,
  });
  return (
    <span
      {...rest}
      data-slot="save-status"
      data-state={shown}
      className={`${styles.status} ${className}`}
    >
      <span {...layer('saving')} aria-hidden="true">
        <Spinner size={12} label={null} />
        Saving…
      </span>
      <span {...layer('saved')} aria-hidden="true">
        <Check size={14} />
        Saved{time && <span className={styles.time}>{time}</span>}
      </span>
      <span {...layer('failed')} className={styles.failed}>
        <span aria-hidden="true">Not saved.</span>
        {onRetry && (
          <TextLink
            variant="inherit"
            onClick={(event) => {
              if (event.detail === 0) {
                event.currentTarget
                  .closest('[data-slot="field-note"]')
                  ?.querySelector<HTMLElement>('input, textarea, [role="combobox"]')
                  ?.focus();
              }
              if (state !== 'saving') onRetry();
            }}
          >
            Try again
          </TextLink>
        )}
      </span>
      <span role="status" className="visually-hidden">
        {shown === 'saved' && `Saved${time ? ` at ${time}` : ''}`}
        {shown === 'failed' && 'Not saved. What you typed is still here.'}
      </span>
    </span>
  );
}

export function ChangedMark() {
  return (
    <span data-slot="changed-mark" className={styles.changed}>
      <span className="visually-hidden">Changed, not saved</span>
    </span>
  );
}

export function FieldNote({
  note,
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { note?: ReactNode }) {
  return (
    <div {...rest} data-slot="field-note" className={`${styles.field} ${className}`}>
      {children}
      {note && <div className={styles.note}>{note}</div>}
    </div>
  );
}

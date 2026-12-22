'use client';

import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Button } from './button';
import { AnimatedNumber, slowFactor, useReducedMotion, useSlowMotion } from './motion';
import styles from './unsaved-bar.module.css';

const shakeLength = 320;
const flashLength = 900;

export type UnsavedBarProps = Omit<ComponentProps<'div'>, 'children'> & {
  count: number;
  saving?: boolean;
  error?: string;
  nudge?: number;
  shortcut?: boolean;
  saveLabel?: string;
  onSave: () => void;
  onDiscard: () => void;
};

export function UnsavedBar({
  count,
  saving = false,
  error,
  nudge = 0,
  shortcut = true,
  saveLabel = 'Save',
  onSave,
  onDiscard,
  className = '',
  ...rest
}: UnsavedBarProps) {
  const open = count > 0;
  const [shown, setShown] = useState(count);
  if (open && count !== shown) setShown(count);
  const bar = useRef<HTMLDivElement>(null);
  const flash = useRef<HTMLSpanElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const factor = useSlowMotion() ? slowFactor : 1;
  const reduced = useReducedMotion();
  const answered = useRef(nudge);

  useEffect(() => {
    if (nudge === answered.current) return;
    answered.current = nudge;
    flash.current!.animate(
      { opacity: [0, 1, 1, 0], offset: [0, 0.12, 0.5, 1] },
      { duration: flashLength * factor, easing: 'linear' },
    );
    if (reduced) return;
    bar.current!.animate(
      { translate: ['0', '-6px', '5px', '-3px', '2px', '0'] },
      { duration: shakeLength * factor, easing: 'ease-out' },
    );
  }, [nudge, factor, reduced]);

  useEffect(() => {
    if (open || !bar.current?.contains(document.activeElement)) return;
    if (cameFrom.current?.isConnected) cameFrom.current.focus();
  }, [open]);

  useEffect(() => {
    if (!open || saving || !shortcut) return;
    const listen = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 's' || !(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!event.repeat) onSave();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, [open, saving, shortcut, onSave]);

  return (
    <div {...rest} data-slot="unsaved-bar" className={`${styles.dock} ${className}`}>
      <div
        ref={bar}
        role="group"
        aria-label="Changes not saved"
        data-open={open || undefined}
        data-failed={Boolean(error) || undefined}
        inert={!open}
        className={styles.bar}
        onFocus={(event) => {
          const from = event.relatedTarget;
          if (from instanceof HTMLElement && !event.currentTarget.contains(from)) {
            cameFrom.current = from;
          }
        }}
      >
        <span ref={flash} aria-hidden="true" className={styles.flash} />
        <span aria-hidden="true" className={styles.dot} />
        <span className={styles.text}>
          {error ?? (
            <>
              <AnimatedNumber value={shown} motion="change" /> {shown === 1 ? 'change' : 'changes'}
              <span className={styles.more}> not saved</span>
            </>
          )}
        </span>
        <Button variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
          Discard
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={saving}
          shortcut={shortcut ? '⌘S' : undefined}
          aria-keyshortcuts={shortcut ? 'Meta+S Control+S' : undefined}
          onClick={onSave}
        >
          {saveLabel}
        </Button>
      </div>
      <span role="status" className="visually-hidden">
        {open && (error ?? 'You have changes that are not saved.')}
      </span>
      <span key={nudge} role="alert" className="visually-hidden">
        {open && nudge > 0 && 'Save or discard your changes before you leave.'}
      </span>
    </div>
  );
}

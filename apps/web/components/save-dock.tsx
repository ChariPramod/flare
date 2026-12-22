'use client';
import { useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Banner } from './ds/banner';
import { ConfirmDialog } from './ds/dialog';
import { UnsavedBar } from './ds/unsaved-bar';
import styles from './save-dock.module.css';

export const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function holdFocus() {
  const element = document.activeElement as HTMLElement | null;
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  return () =>
    requestAnimationFrame(() => {
      if (!element?.isConnected || document.activeElement !== document.body) return;
      element.focus({ preventScroll: true });
      if (!element.isContentEditable || !range || !element.contains(range.startContainer)) return;
      selection!.removeAllRanges();
      selection!.addRange(range);
    });
}

export function SaveDock({
  count,
  saving,
  error,
  label,
  onSave,
  onDiscard,
}: {
  count: number;
  saving: boolean;
  error?: unknown;
  label: string;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const cameFrom = useRef<HTMLElement>(null);
  const discarded = useRef(false);
  return (
    <>
      <div
        className={styles.dock}
        onFocus={(event) => {
          const from = event.relatedTarget;
          if (
            from instanceof HTMLElement &&
            !event.currentTarget.contains(from) &&
            !from.closest('[role="alertdialog"]')
          )
            cameFrom.current = from;
        }}
      >
        {Boolean(error) && (
          <div className={styles.error}>
            <Banner tone="red">{words(error)}</Banner>
          </div>
        )}
        <UnsavedBar
          count={count}
          saving={saving}
          error={error ? 'Not saved' : undefined}
          saveLabel={label}
          onSave={onSave}
          onDiscard={() => setAsking(true)}
        />
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Undo2 size={18} aria-hidden="true" />}
        title="Discard your changes?"
        description="This brings back the saved version. What you changed since then is gone."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => {
          discarded.current = true;
          onDiscard();
        }}
        onCloseAutoFocus={(event) => {
          if (!discarded.current) return;
          discarded.current = false;
          event.preventDefault();
          const place = cameFrom.current?.isConnected
            ? cameFrom.current
            : document.getElementById('main-content');
          place?.focus({ preventScroll: true });
        }}
      />
    </>
  );
}

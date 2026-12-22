'use client';

import * as Radix from '@radix-ui/react-dialog';
import { Trash2, X } from 'lucide-react';
import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button, IconButton } from './button';
import { useReturnFocus } from './overlay-focus';
import { ScrollBody } from './scroll-body';
import styles from './dialog.module.css';

export const Dialog = Radix.Root;
export const DialogTrigger = Radix.Trigger;
export const DialogClose = Radix.Close;

export function DialogContent({
  size = 'default',
  className = '',
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...rest
}: ComponentProps<typeof Radix.Content> & { size?: 'default' | 'wide' }) {
  const focus = useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <Radix.Portal>
      <Radix.Overlay data-slot="dialog-scrim" data-reduced="fade" className={styles.scrim} />
      <Radix.Content
        {...rest}
        {...focus}
        data-slot="dialog"
        data-size={size}
        data-reduced="fade"
        className={`${styles.dialog} ${className}`}
      />
    </Radix.Portal>
  );
}

export function DialogHeader({
  title,
  description,
  close = true,
}: {
  title: ReactNode;
  description?: ReactNode;
  close?: boolean;
}) {
  return (
    <header data-slot="dialog-header" className={styles.header}>
      <div className={styles.words}>
        <Radix.Title className={styles.title}>{title}</Radix.Title>
        {description && (
          <Radix.Description className={styles.description}>{description}</Radix.Description>
        )}
      </div>
      {close && (
        <Radix.Close asChild>
          <IconButton label="Close" size="sm" className={styles.close}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </Radix.Close>
      )}
    </header>
  );
}

export function DialogBody({ className = '', ...rest }: ComponentProps<typeof ScrollBody>) {
  return <ScrollBody {...rest} data-slot="dialog-body" className={`${styles.body} ${className}`} />;
}

export function DialogFooter({ className = '', ...rest }: ComponentProps<'footer'>) {
  return <footer {...rest} data-slot="dialog-footer" className={`${styles.footer} ${className}`} />;
}

export type ConfirmFaceProps = {
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  icon?: ReactNode;
  error?: string;
  loading?: boolean;
  onConfirm?: () => void;
  cancelRef?: ComponentProps<'button'>['ref'];
};

export function ConfirmFace({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  icon = <Trash2 size={18} aria-hidden="true" />,
  error,
  loading,
  onConfirm,
  cancelRef,
}: ConfirmFaceProps) {
  return (
    <>
      <div className={styles.confirm}>
        <span className={styles.tile} aria-hidden="true">
          {icon}
        </span>
        <div className={styles.words}>
          <Radix.Title className={styles.title}>{title}</Radix.Title>
          <Radix.Description className={styles.description}>{description}</Radix.Description>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
        </div>
      </div>
      <DialogFooter>
        <Radix.Close asChild>
          <Button ref={cancelRef} variant="outline" disabled={loading}>
            {cancelLabel}
          </Button>
        </Radix.Close>
        <Button variant="danger" loading={loading} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  ...face
}: Omit<ConfirmFaceProps, 'error' | 'loading' | 'onConfirm' | 'cancelRef'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const change = (next: boolean) => {
    if (loading) return;
    setError('');
    onOpenChange(next);
  };
  const confirm = async () => {
    setLoading(true);
    setError('');
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'That did not work. Try again.');
    } finally {
      setLoading(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        role="alertdialog"
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
      >
        <ConfirmFace
          {...face}
          cancelRef={cancel}
          loading={loading}
          error={error}
          onConfirm={confirm}
        />
      </DialogContent>
    </Dialog>
  );
}

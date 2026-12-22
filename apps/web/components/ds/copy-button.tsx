'use client';

import { Copy } from 'lucide-react';
import { ActionButton, StatusIcon } from './action-button';
import { IconButton, type ButtonSize, type ButtonVariant } from './button';
import { useAction, type ActionState } from './use-action';
import styles from './action-button.module.css';

export type CopyButtonProps = {
  value: string;
  label?: string;
  labelled?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  state?: ActionState;
  className?: string;
};

export function CopyButton({
  value,
  label = 'Copy',
  labelled = false,
  variant,
  state: shownState,
  className = '',
  ...rest
}: CopyButtonProps) {
  const copy = () => navigator.clipboard.writeText(value);
  const action = useAction(copy);
  const state = shownState ?? action.state;
  if (labelled) {
    return (
      <ActionButton
        {...rest}
        className={className}
        variant={variant ?? 'outline'}
        state={shownState}
        label={label}
        busyLabel="Copying"
        doneLabel="Copied"
        failedLabel="Not copied"
        icon={<Copy size={16} />}
        onAction={copy}
      />
    );
  }
  return (
    <>
      <IconButton
        {...rest}
        variant={variant}
        label={label}
        data-slot="copy-button"
        data-state={state}
        className={`${styles.root} ${className}`}
        onClick={action.run}
      >
        <StatusIcon state={state} icon={<Copy size={16} />} />
      </IconButton>
      <span role="status" className="visually-hidden">
        {state === 'done' && 'Copied'}
        {state === 'failed' && 'Not copied'}
      </span>
    </>
  );
}

'use client';

import { X } from 'lucide-react';
import type { ComponentProps, KeyboardEvent } from 'react';
import styles from './tag-input.module.css';

export function Tag({
  value,
  label = value,
  problem,
  picked = false,
  fresh = false,
  disabled = false,
  onRemove,
  onRemoveKeyDown,
  ...rest
}: Omit<ComponentProps<'span'>, 'children' | 'className'> & {
  value: string;
  label?: string;
  problem?: string | null;
  picked?: boolean;
  fresh?: boolean;
  disabled?: boolean;
  onRemove?: () => void;
  onRemoveKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <span
      role="listitem"
      {...rest}
      data-slot="tag"
      data-invalid={problem ? '' : undefined}
      data-picked={picked || undefined}
      data-new={fresh || undefined}
      className={styles.tag}
    >
      <span className={styles.text}>{label}</span>
      {problem && <span className="visually-hidden">, not valid. {problem}</span>}
      {onRemove && (
        <button
          type="button"
          tabIndex={-1}
          data-slot="tag-remove"
          aria-label={`Remove ${label}`}
          disabled={disabled}
          className={styles.remove}
          onClick={onRemove}
          onKeyDown={onRemoveKeyDown}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

const longest = 30;

export function TagRuler({
  labels,
  removable = true,
  ref,
}: {
  labels: string[];
  removable?: boolean;
  ref: ComponentProps<'span'>['ref'];
}) {
  return (
    <span ref={ref} aria-hidden="true" className={styles.ruler}>
      {labels.slice(0, longest).map((label, index) => (
        <span key={index} className={styles.tag}>
          <span className={styles.text}>{label}</span>
          {removable && <span className={styles.remove} />}
        </span>
      ))}
    </span>
  );
}

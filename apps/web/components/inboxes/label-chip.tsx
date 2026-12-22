import { X } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { AppliedLabel } from './labels';
import styles from './label-chip.module.css';

export function LabelDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className={styles.dot}
      style={{ '--label-color': color } as CSSProperties}
    />
  );
}

export function LabelChip({ label, onRemove }: { label: AppliedLabel; onRemove?: () => void }) {
  return (
    <span
      title={label.name}
      className={styles.chip}
      style={{ '--label-color': label.color } as CSSProperties}
    >
      <LabelDot color={label.color} />
      <span className={styles.name}>{label.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove label ${label.name}`}
          className={styles.remove}
          onClick={onRemove}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

'use client';

import { Check, CircleAlert, FileSpreadsheet, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton } from './button';
import { formatBytes, formatSent } from './files';
import { Progress } from './progress';
import styles from './upload-list.module.css';

export type Upload = {
  state: 'uploading' | 'done' | 'failed';
  sent?: number;
  title?: ReactNode;
  detail?: ReactNode;
};
export type UploadItem = Upload & { id: string; name: string; size: number };

export const uploadIcon = { uploading: FileSpreadsheet, done: Check, failed: CircleAlert };

export function uploadDetail({ state, sent = 0, detail }: Upload, size: number) {
  if (detail) return detail;
  if (state === 'uploading') return formatSent(sent, size);
  return state === 'done' ? formatBytes(size) : 'It did not arrive';
}

export function UploadProgress({
  name,
  sent = 0,
  size,
}: {
  name: string;
  sent?: number;
  size: number;
}) {
  const percent = size ? Math.round((Math.min(sent, size) / size) * 100) : 0;
  return (
    <span data-slot="upload-progress" className={styles.progress}>
      <Progress
        label={`Adding ${name}`}
        value={sent}
        max={size}
        unit="percent"
        size="sm"
        tone="sage"
      />
      <span aria-hidden="true" className={styles.percent}>
        {percent}%
      </span>
    </span>
  );
}

function UploadRow({
  item,
  onRetry,
  onRemove,
}: {
  item: UploadItem;
  onRetry?: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const { id, name, size, state, sent, title } = item;
  const Icon = uploadIcon[state];
  const uploading = state === 'uploading';
  return (
    <li data-slot="upload-row" data-state={state} className={styles.row}>
      <span className={styles.icon}>
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className={styles.words}>
        <span className={styles.top}>
          <span className={styles.name}>{title ?? name}</span>
          {uploading && <span className={styles.sent}>{uploadDetail(item, size)}</span>}
        </span>
        <span role={uploading ? undefined : 'status'} className={styles.detail}>
          {uploading ? (
            <UploadProgress name={name} sent={sent} size={size} />
          ) : (
            uploadDetail(item, size)
          )}
        </span>
      </span>
      <span className={styles.actions}>
        {state === 'failed' && onRetry && (
          <Button
            size="xs"
            variant="outline"
            aria-label={`Try ${name} again`}
            onClick={() => onRetry(id)}
          >
            Try again
          </Button>
        )}
        <IconButton
          label={uploading ? `Stop ${name}` : `Remove ${name}`}
          size="xs"
          onClick={() => onRemove(id)}
        >
          <X size={16} aria-hidden="true" />
        </IconButton>
      </span>
    </li>
  );
}

export function UploadList({
  items,
  onRetry,
  onRemove,
  label = 'Files',
  className = '',
}: {
  items: UploadItem[];
  onRetry?: (id: string) => void;
  onRemove: (id: string) => void;
  label?: string;
  className?: string;
}) {
  if (!items.length) return null;
  return (
    <ul aria-label={label} data-slot="upload-list" className={`${styles.list} ${className}`}>
      {items.map((item) => (
        <UploadRow key={item.id} item={item} onRetry={onRetry} onRemove={onRemove} />
      ))}
    </ul>
  );
}

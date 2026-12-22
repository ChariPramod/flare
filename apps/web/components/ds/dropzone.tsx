'use client';

import { CircleAlert, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button, IconButton } from './button';
import styles from './dropzone.module.css';
import { fileProblem, formatBytes } from './files';
import { useField } from './text-field';

export function Dropzone({
  file,
  onFileChange,
  extensions = ['.csv'],
  maxBytes = 10_000_000,
  title = 'Drop a CSV file here',
  hint,
  id,
  invalid,
  disabled = false,
  className = '',
}: {
  file: File | null;
  onFileChange: (file: File | null) => void;
  extensions?: string[];
  maxBytes?: number;
  title?: ReactNode;
  hint?: ReactNode;
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const take = (files: FileList | null) => {
    const next = files?.[0];
    if (!next) return;
    const found =
      files.length > 1 ? 'Add one file at a time' : fileProblem(next, { extensions, maxBytes });
    setProblem(found);
    if (!found) onFileChange(next);
  };
  const onDrag = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    if (event.type === 'dragleave') {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    } else if (event.type === 'drop') {
      setOver(false);
      take(event.dataTransfer?.files ?? null);
    } else setOver(true);
  };
  const limit = `Up to ${formatBytes(maxBytes)}`;
  const state = over ? 'over' : problem ? 'rejected' : file ? 'chosen' : 'rest';
  const { Icon, first, second } = {
    over: { Icon: Upload, first: 'Let go to add it', second: hint },
    rejected: { Icon: CircleAlert, first: 'We can’t use this file', second: problem },
    chosen: {
      Icon: FileSpreadsheet,
      first: file?.name,
      second: file && <span className={styles.size}>{formatBytes(file.size)}</span>,
    },
    rest: { Icon: Upload, first: title, second: hint },
  }[state];

  return (
    <div
      data-slot="dropzone"
      data-state={state}
      data-invalid={control.invalid || undefined}
      data-disabled={disabled || undefined}
      className={`${styles.root} ${className}`}
      onDragEnter={onDrag}
      onDragOver={onDrag}
      onDragLeave={onDrag}
      onDrop={onDrag}
      onClick={(event) => {
        if (!disabled && !(event.target as Element).closest('button, input'))
          input.current?.click();
      }}
    >
      <input
        ref={input}
        type="file"
        hidden
        accept={extensions.join(',')}
        disabled={disabled}
        onChange={(event) => {
          take(event.target.files);
          event.target.value = '';
        }}
      />
      <span className={styles.icon}>
        <Icon size={18} aria-hidden="true" />
      </span>
      <span id={messageId} role="status" className={styles.words}>
        <span className={styles.first}>{first}</span>
        <span className={styles.second}>
          <span>{second ?? limit}</span>
          <span aria-hidden="true" className={styles.room}>
            {hint ?? limit}
          </span>
        </span>
      </span>
      <span className={styles.actions}>
        <Button
          ref={browse}
          id={control.id}
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-labelledby={control.labelId && `${control.labelId} ${control.id}`}
          aria-describedby={[messageId, control.describedBy].filter(Boolean).join(' ')}
          onClick={() => input.current?.click()}
        >
          {file ? 'Replace' : 'Choose a file'}
        </Button>
        {file && (
          <IconButton
            label={`Remove ${file.name}`}
            size="sm"
            disabled={disabled}
            onClick={() => {
              setProblem(null);
              onFileChange(null);
              browse.current?.focus();
            }}
          >
            <X size={16} aria-hidden="true" />
          </IconButton>
        )}
      </span>
    </div>
  );
}

'use client';

import { CircleAlert, FileSpreadsheet, Upload as UploadIcon, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button, IconButton } from './button';
import styles from './dropzone.module.css';
import { fileProblem, formatBytes } from './files';
import { useField } from './text-field';
import { UploadProgress, uploadDetail, uploadIcon, type Upload } from './upload-list';

export function Dropzone({
  file = null,
  onFileChange,
  extensions = ['.csv'],
  maxBytes = 10_000_000,
  title = 'Drop a CSV file here',
  hint,
  upload,
  onRetry,
  onFilesAdd,
  id,
  invalid,
  disabled = false,
  className = '',
}: {
  file?: File | null;
  onFileChange?: (file: File | null) => void;
  extensions?: string[];
  maxBytes?: number;
  title?: ReactNode;
  hint?: ReactNode;
  upload?: Upload;
  onRetry?: () => void;
  onFilesAdd?: (files: File[]) => void;
  id?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const busy = Boolean(file) && upload?.state === 'uploading';
  const held = useRef(false);
  const hold = () => {
    held.current = [browse.current, stop.current].some(
      (button) => button !== null && button === document.activeElement,
    );
  };
  useLayoutEffect(() => {
    const lost = [document.body, browse.current, stop.current].includes(
      document.activeElement as HTMLButtonElement,
    );
    if (held.current && lost) (busy ? stop : browse).current?.focus();
    held.current = false;
  }, [busy, file]);

  const take = (files: FileList | null) => {
    if (!files?.length) return;
    hold();
    const rules = { extensions, maxBytes };
    if (onFilesAdd) {
      const problems = [...files].map((item) => fileProblem(item, rules));
      setProblem(problems.find(Boolean) ?? null);
      const good = [...files].filter((_, index) => !problems[index]);
      if (good.length) onFilesAdd(good);
      return;
    }
    const next = files[0]!;
    const found = files.length > 1 ? 'Add one file at a time' : fileProblem(next, rules);
    setProblem(found);
    if (!found) onFileChange?.(next);
  };
  const onDrag = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (disabled || busy) {
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.dataTransfer.dropEffect = 'copy';
    if (event.type === 'dragleave') {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    } else if (event.type === 'drop') {
      setOver(false);
      take(event.dataTransfer.files);
    } else setOver(true);
  };
  const limit = `Up to ${formatBytes(maxBytes)}`;
  const phase = file && upload?.state;
  const state = over ? 'over' : problem ? 'rejected' : (phase ?? (file ? 'chosen' : 'rest'));
  const size = file && <span className={styles.size}>{formatBytes(file.size)}</span>;
  const { Icon, first, second } = {
    over: { Icon: UploadIcon, first: 'Let go to add it', second: hint },
    rejected: { Icon: CircleAlert, first: 'We can’t use this file', second: problem },
    chosen: { Icon: FileSpreadsheet, first: file?.name, second: size },
    rest: { Icon: UploadIcon, first: title, second: hint },
    ...(['uploading', 'done', 'failed'] as const).reduce(
      (all, name) => ({
        ...all,
        [name]: {
          Icon: uploadIcon[name],
          first: upload?.title ?? file?.name,
          second: upload && file && uploadDetail(upload, file.size),
        },
      }),
      {} as Record<
        Upload['state'],
        { Icon: typeof UploadIcon; first: ReactNode; second: ReactNode }
      >,
    ),
  }[state];
  const retry = state === 'failed' && onRetry;
  const label = retry
    ? 'Try again'
    : state === 'rejected' || state === 'done' || state === 'failed'
      ? 'Choose another'
      : file
        ? 'Replace'
        : onFilesAdd
          ? 'Choose files'
          : 'Choose a file';
  const clear = () => {
    hold();
    setProblem(null);
    onFileChange?.(null);
  };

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
        if (!disabled && !busy && !(event.target as Element).closest('button, input'))
          input.current?.click();
      }}
    >
      <input
        ref={input}
        type="file"
        hidden
        multiple={Boolean(onFilesAdd)}
        accept={extensions.join(',')}
        disabled={disabled || busy}
        onChange={(event) => {
          take(event.target.files);
          event.target.value = '';
        }}
      />
      <span className={styles.icon}>
        <Icon size={18} aria-hidden="true" />
      </span>
      <span id={messageId} role={busy ? undefined : 'status'} className={styles.words}>
        <span className={styles.first}>{first}</span>
        <span className={styles.second}>
          <span>{second ?? limit}</span>
          <span aria-hidden="true" className={styles.room}>
            {hint ?? limit}
          </span>
        </span>
      </span>
      <span className={styles.actions}>
        {busy && file && <UploadProgress name={file.name} sent={upload?.sent} size={file.size} />}
        <Button
          ref={browse}
          id={control.id}
          size="sm"
          variant="outline"
          disabled={disabled}
          hidden={busy}
          aria-labelledby={control.labelId && `${control.labelId} ${control.id}`}
          aria-describedby={[messageId, control.describedBy].filter(Boolean).join(' ')}
          onClick={() => {
            if (!retry) return input.current?.click();
            hold();
            retry();
          }}
        >
          {label}
        </Button>
        {file && (
          <IconButton
            ref={stop}
            label={busy ? `Stop ${file.name}` : `Remove ${file.name}`}
            size="sm"
            disabled={disabled}
            onClick={clear}
          >
            <X size={16} aria-hidden="true" />
          </IconButton>
        )}
      </span>
    </div>
  );
}

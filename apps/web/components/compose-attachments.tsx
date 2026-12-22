'use client';
import { Paperclip } from 'lucide-react';
import { useRef, useState } from 'react';
import { useApi } from '../lib/api';
import { fileSize } from './compose-parts';
import { Button } from './ds/button';
import { UploadList } from './ds/upload-list';
import { Quiet } from './sending-parts';
import styles from './sending.module.css';

type EmailCapabilities = {
  attachment_max_bytes: number;
  attachment_max_count: number;
  mime_max_bytes: number;
};
type Chosen = { id: string; file: File };

export function useAttachments() {
  const capabilities = useApi<EmailCapabilities>('email-capabilities');
  const [files, setFiles] = useState<Chosen[]>([]);
  const limits = capabilities.error ? undefined : capabilities.data;
  const totalBytes = files.reduce((sum, { file }) => sum + file.size, 0);
  const maxBytes = limits?.attachment_max_bytes;
  const maxCount = limits?.attachment_max_count ?? 50;
  const problem =
    files.length > maxCount
      ? `Select at most ${maxCount} attachments. Remove files before sending.`
      : maxBytes !== undefined && totalBytes > maxBytes
        ? `Combined attachments exceed the ${fileSize(maxBytes)} limit. Remove files before sending.`
        : null;
  return {
    capabilities,
    files,
    setFiles,
    limits,
    totalBytes,
    problem,
    blocked: Boolean(problem) || (files.length > 0 && !limits),
  };
}

export function ComposeAttachments({
  capabilities,
  files,
  setFiles,
  limits,
  totalBytes,
}: ReturnType<typeof useAttachments>) {
  const picker = useRef<HTMLInputElement>(null);
  const nextFile = useRef(0);
  return (
    <div className={styles.attachments}>
      <div className={styles.attachmentsHead}>
        <div>
          <p className={styles.attachmentsTitle}>Attachments</p>
          <Quiet>
            {limits
              ? `${fileSize(limits.attachment_max_bytes)} combined, up to ${limits.attachment_max_count} files. Final MIME limit: ${fileSize(limits.mime_max_bytes)}.`
              : capabilities.isPending
                ? 'Loading configured attachment limits…'
                : 'Attachment limits are unavailable. Retry before sending attachments, or remove them to send without attachments.'}
          </Quiet>
        </div>
        {!limits && !capabilities.isPending && (
          <Button
            size="sm"
            variant="ghost"
            loading={capabilities.isFetching}
            onClick={() => void capabilities.refetch()}
          >
            Retry attachment limits
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          leading={<Paperclip size={16} aria-hidden="true" />}
          onClick={() => picker.current?.click()}
        >
          Add files
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Attachments"
          onChange={(event) => {
            const added = Array.from(event.target.files ?? [], (file) => ({
              id: String(nextFile.current++),
              file,
            }));
            setFiles((current) => [...current, ...added]);
            event.currentTarget.value = '';
          }}
        />
      </div>
      <UploadList
        label="Selected attachments"
        items={files.map(({ id, file }) => ({
          id,
          name: file.name,
          size: file.size,
          state: 'done',
          detail: fileSize(file.size),
        }))}
        onRemove={(id) => setFiles((current) => current.filter((item) => item.id !== id))}
      />
      {files.length > 0 && (
        <Quiet>
          {files.length} {files.length === 1 ? 'attachment' : 'attachments'} ·{' '}
          {fileSize(totalBytes)} selected
        </Quiet>
      )}
    </div>
  );
}

'use client';
import { Download, Paperclip } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatBytes } from '../ds/files';
import { Spinner } from '../ds/spinner';
import { toast } from '../ds/toast';
import { message } from '../sending-parts';
import styles from './file-button.module.css';

export async function downloadFile(path: string, name: string) {
  try {
    const link = document.createElement('a');
    link.href = (await api<{ download_url: string }>(path)).download_url;
    link.rel = 'noopener noreferrer';
    link.click();
  } catch (error) {
    toast.error(`${name} could not be downloaded`, { description: message(error) });
  }
}

export function FileButton({
  path,
  filename,
  size,
}: {
  path: string;
  filename: string | null;
  size: number | null;
}) {
  const [busy, setBusy] = useState(false);
  const name = filename || 'Unnamed file';
  return (
    <button
      type="button"
      aria-label={`Download ${name}`}
      aria-busy={busy || undefined}
      disabled={busy}
      className={styles.file}
      onClick={() => {
        setBusy(true);
        void downloadFile(path, name).finally(() => setBusy(false));
      }}
    >
      <span className={styles.icon}>
        {busy ? <Spinner size={16} label={null} /> : <Paperclip size={16} aria-hidden="true" />}
      </span>
      <span title={name} className={styles.name}>
        {name}
      </span>
      {size !== null && <span className={styles.size}>{formatBytes(size)}</span>}
      <Download size={14} aria-hidden="true" className={styles.arrow} />
    </button>
  );
}

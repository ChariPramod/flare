'use client';

import { useEffect, useRef, useState } from 'react';
import { Dropzone } from '../../../components/ds/dropzone';
import { UploadList, type Upload, type UploadItem } from '../../../components/ds/upload-list';
import { Specimen, State } from '../specimen';
import styles from './inputs.module.css';

const hint = 'CSV, up to 10 MB. The first row holds the column names.';
const sample = (name: string, size: number) => new File([new Uint8Array(size)], name);

function DropDemo({
  start,
  upload,
  disabled,
}: {
  start?: 'over' | 'reject' | 'file';
  upload?: Upload;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!start) return;
    const zone = ref.current!.querySelector('[data-slot="dropzone"]')!;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(
      start === 'reject'
        ? sample('contacts.pdf', 1)
        : sample('newsletter-contacts.csv', upload ? 8_200_000 : 184_320),
    );
    zone.dispatchEvent(
      new DragEvent(start === 'over' ? 'dragenter' : 'drop', { bubbles: true, dataTransfer }),
    );
  }, [start, upload]);
  return (
    <div ref={ref} className={styles.zone}>
      <Dropzone
        file={file}
        onFileChange={setFile}
        upload={file ? upload : undefined}
        onRetry={() => undefined}
        disabled={disabled}
        hint={hint}
      />
    </div>
  );
}

const uploading: Upload = { state: 'uploading', sent: 5_100_000 };
const done: Upload = { state: 'done', title: '8,240 addresses', detail: '12 repeats left out' };
const failed: Upload = {
  state: 'failed',
  title: 'No email column',
  detail: 'Name one column “email”',
};

function advance(upload: UploadItem): UploadItem {
  if (upload.state !== 'uploading') return upload;
  const sent = Math.min((upload.sent ?? 0) + upload.size / 12, upload.size);
  if (upload.name.includes('partners') && upload.title === undefined && sent > upload.size / 2) {
    return { ...upload, state: 'failed', sent: 0, detail: 'The connection was lost' };
  }
  return sent < upload.size ? { ...upload, sent } : { ...upload, state: 'done', sent };
}

function LiveUpload() {
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<Upload>();
  const running = file !== null && upload?.state === 'uploading';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setUpload((current) => {
        const sent = (current?.sent ?? 0) + file.size / 10;
        if (current?.state !== 'uploading') return current;
        return sent < file.size ? { state: 'uploading', sent } : done;
      });
    }, 260);
    return () => clearInterval(timer);
  }, [running, file]);
  return (
    <div className={styles.zone} data-demo="live-upload">
      <Dropzone
        file={file}
        upload={upload}
        hint={hint}
        onFileChange={(next) => {
          setFile(next);
          setUpload(next ? { state: 'uploading', sent: 0 } : undefined);
        }}
      />
    </div>
  );
}

const queue: UploadItem[] = [
  { id: 'a', name: 'subscribers.csv', size: 8_200_000, state: 'uploading', sent: 5_100_000 },
  { id: 'b', name: 'customers.csv', size: 2_400_000, state: 'done', detail: '3,120 addresses' },
  { id: 'c', name: 'partners.csv', size: 640_000, state: 'failed', detail: 'No email column' },
];

function Queue({ still = false }: { still?: boolean }) {
  const [items, setItems] = useState(still ? queue : []);
  const running = !still && items.some(({ state }) => state === 'uploading');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setItems((current) => current.map(advance)), 260);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <div className={`${styles.zone} ${styles.stack}`} data-demo={still ? undefined : 'queue'}>
      {!still && (
        <Dropzone
          title="Drop CSV files here"
          hint="Up to 10 MB each"
          onFilesAdd={(files) =>
            setItems((current) => [
              ...current,
              ...files.map((file, index) => ({
                id: `${file.name}-${current.length + index}-${file.lastModified}`,
                name: file.name,
                size: file.size,
                state: 'uploading' as const,
                sent: 0,
              })),
            ])
          }
        />
      )}
      <UploadList
        items={items}
        onRemove={(id) => setItems((current) => current.filter((item) => item.id !== id))}
        onRetry={(id) =>
          setItems((current) =>
            current.map((item) =>
              item.id === id
                ? { ...item, state: 'uploading', sent: 0, detail: undefined, title: item.name }
                : item,
            ),
          )
        }
      />
    </div>
  );
}

export function FileSpecimen() {
  return (
    <Specimen
      title="Dropzone"
      description="For a contacts file. Drop it, or press anywhere in the box. Its height never changes. Several files get a row each."
      motion="border and fill 150ms ease-soft · bar 260ms ease-panel · a new row fades in 150ms"
    >
      <State label="Rest, live">
        <LiveUpload />
      </State>
      <State label="Hover" force="hover">
        <DropDemo />
      </State>
      <State label="A file is over it">
        <DropDemo start="over" />
      </State>
      <State label="Chosen">
        <DropDemo start="file" />
      </State>
      <State label="Uploading">
        <DropDemo start="file" upload={uploading} />
      </State>
      <State label="Done">
        <DropDemo start="file" upload={done} />
      </State>
      <State label="Failed">
        <DropDemo start="file" upload={failed} />
      </State>
      <State label="Rejected">
        <DropDemo start="reject" />
      </State>
      <State label="Disabled">
        <DropDemo disabled />
      </State>
      <State label="Several files, live">
        <Queue />
      </State>
      <State label="Rows: going up, done, failed">
        <Queue still />
      </State>
    </Specimen>
  );
}

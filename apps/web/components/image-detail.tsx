'use client';

import { ExternalLink, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, date, isMissing, isUnknownItem, useApi } from '../lib/api';
import { UsedBeforeDelete } from './audience-usage';
import { Connections } from './connections';
import { authorName } from './content-author';
import { Failure, useReload, Waiting } from './content-parts';
import { Button } from './ds/button';
import { ConfirmDialog } from './ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from './ds/drawer';
import { EmptyState } from './ds/empty-state';
import { formatBytes } from './ds/files';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { Skeleton } from './ds/skeleton';
import { toast } from './ds/toast';
import type { Picture } from './email-builder/image-upload';
import styles from './image-detail.module.css';

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

export function imageTag({ name, url, width, height }: Picture) {
  const words = name.replace(/\.[a-z0-9]+$/i, '').replaceAll(/[-_]+/g, ' ');
  return `<img src="${url}" alt="${escaped(words)}" width="${width}" height="${height}" style="display:block;max-width:100%;height:auto">`;
}

export function DeleteImage({
  picture,
  open,
  onOpenChange,
  onDeleted,
}: {
  picture: Picture;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const reload = useReload('images');
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete “${picture.name}”?`}
      description={
        <>
          Emails you already sent lose this image too, and so does every template that shows it.
          This cannot be undone.
          <UsedBeforeDelete kind="image" id={picture.id} />
        </>
      }
      confirmLabel="Delete image"
      cancelLabel="Keep it"
      onConfirm={async () => {
        await api(`platform/images/${picture.id}`, 'DELETE');
        toast.success(`“${picture.name}” is deleted`);
        onDeleted?.();
        await reload();
      }}
    />
  );
}

export function ImageDrawer({
  id,
  known,
  loading,
  writable,
  onClose,
}: {
  id: string;
  known: Picture[];
  loading: boolean;
  writable: boolean;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  const picture = known.find((item) => item.id === shown);
  return (
    <Drawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        {picture ? (
          <ImageFacts key={shown} picture={picture} writable={writable} onClose={onClose} />
        ) : loading ? (
          <WaitingImage />
        ) : (
          shown && <OlderImage key={shown} id={shown} writable={writable} onClose={onClose} />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function WaitingImage() {
  return (
    <>
      <DrawerHeader title="Image" />
      <DrawerBody>
        <Waiting>
          <Skeleton width="100%" height={240} />
        </Waiting>
      </DrawerBody>
    </>
  );
}

function OlderImage({
  id,
  writable,
  onClose,
}: {
  id: string;
  writable: boolean;
  onClose: () => void;
}) {
  const query = useApi<Picture>(`platform/images/${encodeURIComponent(id)}`);
  if (query.data) return <ImageFacts picture={query.data} writable={writable} onClose={onClose} />;
  if (query.isPending) return <WaitingImage />;
  return (
    <>
      <DrawerHeader title="Image" />
      <DrawerBody>
        {isMissing(query.error) || isUnknownItem(query.error) ? (
          <EmptyState
            kind="no-results"
            size="compact"
            title="This image is not here"
            action={
              <Button variant="outline" onClick={onClose}>
                See all images
              </Button>
            }
          >
            Someone deleted it, or the link belongs to another environment.
          </EmptyState>
        ) : (
          <Failure error={query.error} what="This image" onRetry={() => void query.refetch()} />
        )}
      </DrawerBody>
    </>
  );
}

function ImageFacts({
  picture,
  writable,
  onClose,
}: {
  picture: Picture;
  writable: boolean;
  onClose: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const { id, name, url, width, height, size, content_type: type, created_by: by } = picture;
  const tag = imageTag(picture);
  return (
    <>
      <DrawerHeader title={name} />
      <DrawerBody>
        <div className={styles.stack}>
          <span className={styles.picture}>
            <img src={url} alt="" referrerPolicy="no-referrer" />
          </span>
          <KeyValueList>
            <KeyValue label="Address" copy={url} mono>
              {url}
            </KeyValue>
            <KeyValue label="HTML tag" copy={tag} mono>
              {tag}
            </KeyValue>
            <KeyValue label="Size">
              {width} × {height}, {formatBytes(size)}
            </KeyValue>
            <KeyValue label="Type">{type.replace('image/', '').toUpperCase()}</KeyValue>
            <KeyValue label="Added">
              {date(picture.created_at)}
              {by && ` by ${authorName(by)}`}
            </KeyValue>
          </KeyValueList>
          <Connections kind="image" id={id} title="Where it is used" />
          <p className={styles.note}>
            An address always shows the same picture, so emails you already sent never change. To
            replace it, add the new image and choose it in the places above.
          </p>
        </div>
      </DrawerBody>
      <DrawerFooter>
        {writable && (
          <Button
            variant="danger-outline"
            leading={<Trash2 size={16} aria-hidden="true" />}
            onClick={() => setDeleting(true)}
          >
            Delete
          </Button>
        )}
        <Button
          variant="outline"
          leading={<ExternalLink size={16} aria-hidden="true" />}
          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
        >
          Open full size
        </Button>
      </DrawerFooter>
      <DeleteImage
        picture={picture}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={onClose}
      />
    </>
  );
}

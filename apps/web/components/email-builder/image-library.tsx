'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Ellipsis, ExternalLink, ImagePlus, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { Failure, useReload } from '../content-parts';
import { Button, IconButton } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { useDelayed } from '../ds/delayed';
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ds/dialog';
import { Dropzone } from '../ds/dropzone';
import { EmptyState } from '../ds/empty-state';
import { fileProblem, formatBytes } from '../ds/files';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { Skeleton } from '../ds/skeleton';
import { toast } from '../ds/toast';
import { UploadList, type UploadItem } from '../ds/upload-list';
import { DeleteImage, ImageDrawer } from '../image-detail';
import { words } from '../save-dock';
import type { CursorPage } from '../sending-list';
import { imageRules, uploadImage, type Picture } from './image-upload';
import styles from './image-library.module.css';

type Sending = UploadItem & { file: File };

function useUploads(onArrived: (picture: Picture, alone: boolean) => void) {
  const [items, setItems] = useState<Sending[]>([]);
  const stops = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const running = stops.current;
    return () => running.forEach((stop) => stop.abort());
  }, []);
  const patch = (id: string, next: Partial<Sending>) =>
    setItems((all) => all.map((item) => (item.id === id ? { ...item, ...next } : item)));
  const drop = (id: string) => setItems((all) => all.filter((item) => item.id !== id));
  const send = async (id: string, file: File, alone: boolean) => {
    const stop = new AbortController();
    stops.current.set(id, stop);
    try {
      const picture = await uploadImage(file, {
        signal: stop.signal,
        onSent: (sent) => patch(id, { sent }),
      });
      drop(id);
      onArrived(picture, alone);
    } catch (error) {
      if (!stop.signal.aborted) patch(id, { state: 'failed', detail: words(error) });
    } finally {
      stops.current.delete(id);
    }
  };
  return {
    items,
    add: (files: File[]) => {
      const fresh = files.map((file) => {
        const problem = fileProblem(file, imageRules);
        return {
          id: crypto.randomUUID(),
          name: file.name,
          size: file.size,
          file,
          state: problem ? ('failed' as const) : ('uploading' as const),
          detail: problem ?? undefined,
        };
      });
      setItems((all) => [...fresh, ...all]);
      for (const { id, file, state } of fresh)
        if (state === 'uploading') void send(id, file, files.length === 1);
    },
    retry: (id: string) => {
      const item = items.find((one) => one.id === id);
      if (!item) return;
      patch(id, { state: 'uploading', sent: 0, detail: undefined });
      void send(id, item.file, false);
    },
    remove: (id: string) => {
      stops.current.get(id)?.abort();
      drop(id);
    },
  };
}

function Tile({
  picture,
  writable,
  onChoose,
  onOpen,
  onDelete,
}: {
  picture: Picture;
  writable: boolean;
  onChoose?: () => void;
  onOpen?: () => void;
  onDelete: () => void;
}) {
  const press = onChoose ?? onOpen;
  const { name, url, width, height, size } = picture;
  const image = <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />;
  return (
    <li className={styles.tile}>
      {press ? (
        <button
          type="button"
          className={styles.picture}
          aria-label={onChoose ? `Use ${name}` : `Open ${name}`}
          onClick={press}
        >
          {image}
        </button>
      ) : (
        <span className={styles.picture}>{image}</span>
      )}
      <span className={styles.words}>
        <span className={styles.name} title={name}>
          {name}
        </span>
        <span className={styles.detail}>
          {width} × {height} · {formatBytes(size)}
        </span>
      </span>
      <span className={styles.actions}>
        <CopyButton value={url} label={`Copy the address of ${name}`} size="xs" />
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`More for ${name}`} size="xs">
              <Ellipsis size={16} aria-hidden="true" />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem
              icon={<ExternalLink />}
              onSelect={() => window.open(url, '_blank', 'noopener,noreferrer')}
            >
              Open full size
            </MenuItem>
            {writable && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Trash2 />} tone="danger" onSelect={onDelete}>
                  Delete
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      </span>
    </li>
  );
}

export function ImageLibrary({
  writable,
  onChoose,
  opened = '',
  onOpen,
}: {
  writable: boolean;
  onChoose?: (picture: Picture) => void;
  opened?: string;
  onOpen?: (id: string) => void;
}) {
  const reload = useReload('images');
  const [asked, setAsked] = useState<Picture>();
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['api', 'platform/images', 'library'],
    queryFn: ({ pageParam, signal }) =>
      api<CursorPage<Picture>>(
        `platform/images?limit=24${pageParam && `&after=${pageParam}`}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    initialPageParam: '',
    getNextPageParam: ({ has_more, data }) => (has_more ? data.at(-1)?.id : undefined),
    retry: false,
  });
  const waiting = useDelayed(query.isPending);
  const uploads = useUploads((picture, alone) => {
    void reload();
    if (onChoose && alone) onChoose(picture);
    else toast.success(`“${picture.name}” is in your images`);
  });
  const paste = useEffectEvent((event: ClipboardEvent) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (!writable || !files.length) return;
    event.preventDefault();
    uploads.add(files);
  });
  useEffect(() => {
    const listen = (event: ClipboardEvent) => paste(event);
    document.addEventListener('paste', listen);
    return () => document.removeEventListener('paste', listen);
  }, []);
  const pictures = query.data?.pages.flatMap(({ data }) => data) ?? [];
  return (
    <div className={styles.library} data-tour="images-library">
      {writable && (
        <Dropzone
          {...imageRules}
          title="Drop or paste images here"
          hint={`PNG, JPEG, GIF or WebP, up to ${formatBytes(imageRules.maxBytes)}`}
          onFilesAdd={uploads.add}
        />
      )}
      <UploadList
        label="Uploads"
        items={uploads.items}
        onRetry={uploads.retry}
        onRemove={uploads.remove}
      />
      {pictures.length ? (
        <ul className={styles.grid} aria-label="Images" data-tour="images-list">
          {pictures.map((picture) => (
            <Tile
              key={picture.id}
              picture={picture}
              writable={writable}
              onChoose={onChoose && (() => onChoose(picture))}
              onOpen={onOpen && (() => onOpen(picture.id))}
              onDelete={() => {
                setAsked(picture);
                setOpen(true);
              }}
            />
          ))}
        </ul>
      ) : query.isPending ? (
        <div className={styles.grid} role="status" aria-label="Loading images">
          {waiting &&
            Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} width="100%" height={176} />
            ))}
        </div>
      ) : query.error ? (
        <Failure error={query.error} what="Your images" onRetry={() => void query.refetch()} />
      ) : (
        <EmptyState icon={<ImagePlus />} title="No images yet">
          {writable
            ? 'Add a logo or a photo once, then use it in every email.'
            : 'Images show up here as soon as someone on your team adds one.'}
        </EmptyState>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className={styles.more}
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Show more images
        </Button>
      )}
      {asked && <DeleteImage picture={asked} open={open} onOpenChange={setOpen} />}
      {onOpen && (
        <ImageDrawer
          id={opened}
          known={pictures}
          loading={query.isPending}
          writable={writable}
          onClose={() => onOpen('')}
        />
      )}
    </div>
  );
}

export function ChooseImage({
  taken,
  onChoose,
}: {
  taken: boolean;
  onChoose: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        leading={<ImagePlus size={16} aria-hidden="true" />}
        onClick={() => setOpen(true)}
      >
        {taken ? 'Replace image' : 'Choose an image'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="wide">
          <DialogHeader
            title="Choose an image"
            description="Add a new one, or click one you already have."
          />
          <DialogBody>
            <ImageLibrary
              writable
              onChoose={({ url }) => {
                onChoose(url);
                setOpen(false);
              }}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

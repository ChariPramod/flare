'use client';
import { Button } from '../ds/button';
import { useDelayed } from '../ds/delayed';
import { EmptyState } from '../ds/empty-state';
import { Skeleton } from '../ds/skeleton';
import { message } from '../sending-parts';
import list from './thread-list.module.css';
import type { Folder } from './view';

const empties: Record<Folder, [string, string]> = {
  inbox: ['Nothing to answer', 'New mail appears here by itself.'],
  approve: [
    'No answers to approve',
    'Answers your assistant writes wait here until you send them.',
  ],
  drafts: ['No drafts', 'What you write is kept here until you send it.'],
  sent: ['Nothing sent yet', 'Conversations you answered or started are listed here.'],
  archive: [
    'Nothing archived',
    'Archive a conversation when it is done. A new answer brings it back.',
  ],
  spam: ['No spam', 'Mail that looks like spam is kept here, away from the inbox.'],
  trash: ['The trash is empty', 'Deleted conversations stay here for 30 days.'],
};

export function RowsSkeleton() {
  const shown = useDelayed(true);
  return (
    <div className={list.waiting} data-shown={shown || undefined} aria-hidden="true">
      {[62, 48, 70, 55, 66, 44].map((width) => (
        <div key={width} className={list.waitingRow}>
          <Skeleton width={28} height={28} />
          <span>
            <Skeleton shape="text" width={`${width - 20}%`} />
            <Skeleton shape="text" width={`${width + 20}%`} />
            <Skeleton shape="text" width={`${width + 10}%`} />
          </span>
        </div>
      ))}
    </div>
  );
}

export function Nothing({ folder }: { folder: Folder }) {
  const [title, words] = empties[folder];
  return (
    <EmptyState size="compact" title={title}>
      {words}
    </EmptyState>
  );
}

export function Failed({
  title,
  error,
  busy,
  onRetry,
}: {
  title: string;
  error: unknown;
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <EmptyState
      kind="failure"
      size="compact"
      title={title}
      action={
        <Button size="sm" variant="outline" loading={busy} onClick={onRetry}>
          Retry
        </Button>
      }
    >
      {message(error)}
    </EmptyState>
  );
}

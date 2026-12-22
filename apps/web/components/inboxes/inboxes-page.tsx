'use client';
import { InboxDesk } from './desk';
import { InboxList } from './inbox-list';

export function InboxesPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <InboxDesk key={id} id={id} writable={writable} />
  ) : (
    <InboxList writable={writable} />
  );
}

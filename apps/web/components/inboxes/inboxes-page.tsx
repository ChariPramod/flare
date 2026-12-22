'use client';
import { redirect } from 'next/navigation';
import { InboxDesk } from './desk';
import { InboxList } from './inbox-list';

export function InboxesPage({ id, writable }: { id?: string; writable: boolean }) {
  if (!id) return <InboxList writable={writable} />;
  const [inbox = '', thread] = id.split('/');
  if (thread) redirect(`/inboxes/${inbox}?${new URLSearchParams({ thread })}`);
  return <InboxDesk key={inbox} id={inbox} writable={writable} />;
}

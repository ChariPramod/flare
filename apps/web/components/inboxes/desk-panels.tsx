'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, FlaskConical, Info, Keyboard, Pencil, Tags, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { api, useApi } from '../../lib/api';
import type { Connections } from '../../lib/connections';
import type { PageAction } from '../ds/page-header';
import { toast } from '../ds/toast';
import { SimulateDialog } from '../received-actions';
import { AboutInbox } from './about-inbox';
import { Assistant } from './assistant';
import type { Inbox } from './data';
import { DeleteInbox, EditInbox, LabelsDialog } from './inbox-dialogs';
import { KeyHelp } from './key-help';
import type { AppliedLabel } from './labels';

export type Panel =
  'assistant' | 'labels' | 'about' | 'simulate' | 'edit' | 'delete' | 'keys' | null;

export function deskActions(writable: boolean, open: (panel: Panel) => void): PageAction[] {
  const own = (action: PageAction) => (writable ? [action] : []);
  return [
    { label: 'Assistant', icon: <Bot size={16} />, onSelect: () => open('assistant') },
    { label: 'Labels', icon: <Tags size={16} />, onSelect: () => open('labels') },
    ...own({
      label: 'Simulate an email',
      icon: <FlaskConical size={16} />,
      onSelect: () => open('simulate'),
    }),
    { label: 'About this inbox', icon: <Info size={16} />, onSelect: () => open('about') },
    ...own({ label: 'Edit inbox', icon: <Pencil size={16} />, onSelect: () => open('edit') }),
    {
      label: 'Keyboard shortcuts',
      icon: <Keyboard size={16} />,
      shortcut: '?',
      onSelect: () => open('keys'),
    },
    ...own({
      label: 'Delete inbox',
      icon: <Trash2 size={16} />,
      danger: true,
      onSelect: () => open('delete'),
    }),
  ];
}

export function DeskPanels({
  inbox,
  labels,
  writable,
  panel,
  onPanel,
  onThread,
}: {
  inbox: Inbox;
  labels: AppliedLabel[];
  writable: boolean;
  panel: Panel;
  onPanel: (panel: Panel) => void;
  onThread: (thread: string) => void;
}) {
  const router = useRouter();
  const client = useQueryClient();
  const domains = useApi<{ id: string; name: string }[]>('domains');
  const received = async (id: string) => {
    const [found] = await Promise.all([
      api<Connections>(`connections/inbound/${id}`),
      client.invalidateQueries({ queryKey: ['api'] }),
    ]);
    const thread = found.data.find(
      (item) => item.kind === 'inbox-thread' && item.parent_id === inbox.id,
    );
    if (thread?.id) onThread(thread.id);
    else toast.info('It arrived outside this inbox', { description: 'Look in Received email.' });
  };
  return (
    <>
      <Assistant
        inbox={inbox}
        labels={labels}
        writable={writable}
        open={panel === 'assistant'}
        onOpenChange={(on) => onPanel(on ? 'assistant' : null)}
      />
      <LabelsDialog
        inbox={inbox.id}
        labels={labels}
        writable={writable}
        open={panel === 'labels'}
        onOpenChange={(on) => onPanel(on ? 'labels' : null)}
      />
      <EditInbox
        inbox={inbox}
        open={panel === 'edit'}
        onOpenChange={(on) => onPanel(on ? 'edit' : null)}
      />
      <DeleteInbox
        inbox={inbox}
        open={panel === 'delete'}
        onOpenChange={(on) => onPanel(on ? 'delete' : null)}
        onDeleted={() => router.replace('/inboxes')}
      />
      <KeyHelp
        writable={writable}
        open={panel === 'keys'}
        onOpenChange={(on) => onPanel(on ? 'keys' : null)}
      />
      <AboutInbox
        inbox={inbox}
        open={panel === 'about'}
        onOpenChange={(on) => onPanel(on ? 'about' : null)}
      />
      <SimulateDialog
        domains={domains.data ?? []}
        loaded={domains.data !== undefined}
        open={panel === 'simulate'}
        onOpenChange={(on) => onPanel(on ? 'simulate' : null)}
        draft={{ to: inbox.email_address }}
        onReceived={(id) => void received(id).catch(() => undefined)}
      />
    </>
  );
}

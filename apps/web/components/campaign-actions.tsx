'use client';

import { CircleX } from 'lucide-react';
import { api } from '../lib/api';
import { useCampaignReload } from './campaign-model';
import { ConfirmDialog } from './ds/dialog';

type ActionProps = {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void | Promise<void>;
};

export const cancelledText = (name: string, status: string) =>
  status === 'scheduled'
    ? `“${name}” will not go out. It is back in your drafts.`
    : `“${name}” is cancelled. Emails already on their way may still arrive.`;

export function DeleteDraft({ id, name, open, onOpenChange, onDone }: ActionProps) {
  const reload = useCampaignReload();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Delete this draft?"
      description={`“${name}” is removed for good. No email has been sent from it.`}
      confirmLabel="Delete draft"
      cancelLabel="Keep it"
      onConfirm={async () => {
        await api(`platform/broadcasts/${id}`, 'DELETE');
        await onDone();
        void reload();
      }}
    />
  );
}

export function CancelCampaign({
  id,
  status,
  open,
  onOpenChange,
  onDone,
}: ActionProps & { status: string }) {
  const reload = useCampaignReload();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={<CircleX size={18} aria-hidden="true" />}
      title="Cancel campaign?"
      description={
        status === 'scheduled'
          ? 'It does not go out. It goes back to your drafts, so you can change it and plan it again.'
          : 'Emails that have not gone out yet are stopped. Emails already on their way still arrive.'
      }
      confirmLabel="Cancel campaign"
      cancelLabel="Keep it"
      onConfirm={async () => {
        await api(`platform/broadcasts/${id}/cancel`, 'POST', {});
        await onDone();
        void reload();
      }}
    />
  );
}

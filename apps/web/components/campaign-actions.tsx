'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CircleX } from 'lucide-react';
import { api } from '../lib/api';
import { ConfirmDialog } from './ds/dialog';

type ActionProps = {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void | Promise<void>;
};

export function DeleteDraft({ id, name, open, onOpenChange, onDone }: ActionProps) {
  const client = useQueryClient();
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
        void client.invalidateQueries({ queryKey: ['api', 'broadcasts'], exact: true });
      }}
    />
  );
}

export function CancelCampaign({ id, open, onOpenChange, onDone }: ActionProps) {
  const client = useQueryClient();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={<CircleX size={18} aria-hidden="true" />}
      title="Cancel campaign?"
      description="Emails that have not gone out yet are stopped. Emails already on their way still arrive."
      confirmLabel="Cancel campaign"
      cancelLabel="Keep it"
      onConfirm={async () => {
        await api(`broadcasts/${id}/cancel`, 'POST', {});
        await onDone();
        void client.invalidateQueries({ queryKey: ['api', 'broadcasts'], exact: true });
      }}
    />
  );
}

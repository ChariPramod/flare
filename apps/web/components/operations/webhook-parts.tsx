'use client';
import { KeyRound, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { api, useAction, useApi } from '../../lib/api';
import { StatusPill } from '../ds/badge';
import { Button } from '../ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { SecretOnce } from '../ds/secret-once';
import { TextLink } from '../ds/text-link';
import { webhookName, type Webhook } from './webhook-data';
import { useHealth } from './webhook-health';

export const useWebhooks = () => useApi<{ data: Webhook[] }>('platform/webhooks?limit=100', 10000);

export function EndpointPill({ webhook }: { webhook: Webhook }) {
  const failing = useHealth(webhook.id).data?.failing_since;
  if (webhook.status === 'enabled')
    return failing ? (
      <StatusPill tone="red">Failing</StatusPill>
    ) : (
      <StatusPill tone="sage">Active</StatusPill>
    );
  return webhook.disabled_reason ? (
    <StatusPill tone="red">Turned off by Flare</StatusPill>
  ) : (
    <StatusPill>Off</StatusPill>
  );
}

export function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader
          title="Save your signing secret"
          description="Your receiver needs it to check that a request comes from Flare."
        />
        <DialogBody>
          <SecretOnce
            value={secret}
            prefix="whsec_"
            label="Signing secret"
            noun="signing secret"
            defaultShown
          />
        </DialogBody>
        <DialogFooter>
          <TextLink href="/webhooks?view=receive" arrow onClick={onClose}>
            How to check a signature
          </TextLink>
          <Button variant="primary" onClick={onClose}>
            I’ve saved it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RotateDialog({
  webhook,
  onSecret,
  onClose,
}: {
  webhook: Webhook;
  onSecret: (secret: string) => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title="Rotate the signing secret?"
      description="New deliveries carry both signatures for 24 hours. Update your receiver in that time."
      confirmLabel="Rotate secret"
      icon={<KeyRound size={18} />}
      onConfirm={async () => {
        const { secret } = await api<{ secret: string }>(
          `webhooks/${webhook.id}/rotate`,
          'POST',
          {},
        );
        onSecret(secret);
      }}
    />
  );
}

export function DeleteDialog({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const router = useRouter();
  const remove = useAction(`platform/webhooks/${webhook.id}`, 'DELETE');
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={`Delete “${webhookName(webhook)}”?`}
      description="It gets no more events, and its past deliveries are deleted with it. To stop it for a while, edit it and switch it off."
      confirmLabel="Delete endpoint"
      icon={<Trash2 size={18} />}
      onConfirm={async () => {
        await remove.mutateAsync(undefined);
        router.push('/webhooks');
      }}
    />
  );
}

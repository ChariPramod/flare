'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  countEmails,
  createEmailBulk,
  emails,
  refusedText,
  type EmailBulkKind,
  type EmailBulkWork,
} from '../lib/email-bulk';
import { ConfirmDialog } from './ds/dialog';
import { toast } from './ds/toast';
import { message } from './sending-parts';

const wording = {
  cancel: {
    title: (count: number) => `Cancel ${emails(count)}?`,
    description: 'They will not be sent. An email that already started to leave cannot be stopped.',
    confirm: 'Cancel emails',
    back: 'Keep them',
    done: 'canceled',
    none: 'None of these emails can still be canceled.',
    Icon: Ban,
  },
  resend: {
    title: (count: number) => `Send ${emails(count)} again?`,
    description:
      'Each one goes out as a new email to the same recipients, with the same content and attachments.',
    confirm: 'Send again',
    back: 'Do not send',
    done: 'sent again',
    none: 'None of these emails can be sent again.',
    Icon: Send,
  },
};

export function useEmailBulk(onFinished: () => void) {
  const client = useQueryClient();
  const run = useRef<ReturnType<typeof createEmailBulk>>(undefined);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<{ kind: EmailBulkKind; count: number }>({
    kind: 'cancel',
    count: 0,
  });
  const [counting, setCounting] = useState<EmailBulkKind>();
  const [reached, setReached] = useState(0);
  const start = async (work: EmailBulkWork) => {
    let count = work.ids.length;
    if (work.filter) {
      setCounting(work.kind);
      try {
        count = await countEmails(work.kind, work.filter, api);
      } catch (error) {
        toast.error('Nothing changed', { description: message(error) });
        return;
      } finally {
        setCounting(undefined);
      }
    }
    if (!count) {
      toast.info(wording[work.kind].none);
      return;
    }
    run.current = createEmailBulk(work, api);
    setReached(0);
    setAsked({ kind: work.kind, count });
    setOpen(true);
  };
  const words = wording[asked.kind];
  const confirm = async () => {
    try {
      const totals = await run.current!(setReached);
      const title = `${emails(totals.done)} ${words.done}`;
      if (totals.refused.size) toast.info(title, { description: refusedText(totals) });
      else toast.success(title);
      onFinished();
    } finally {
      await client.invalidateQueries({ queryKey: ['api'] });
    }
  };
  return {
    start,
    counting,
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        onConfirm={confirm}
        icon={<words.Icon size={18} aria-hidden="true" />}
        title={words.title(asked.count)}
        description={
          reached && reached < asked.count
            ? `${emails(reached)} of ${asked.count.toLocaleString('en')} done. Keep this page open.`
            : words.description
        }
        confirmLabel={words.confirm}
        confirmVariant={asked.kind === 'resend' ? 'primary' : undefined}
        cancelLabel={words.back}
      />
    ),
  };
}

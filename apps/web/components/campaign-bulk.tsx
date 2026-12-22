'use client';

import { CircleX, Copy } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { bulkTakes, runCampaignBulk, type CampaignBulk } from '../lib/campaign-root';
import { useCampaignReload } from './campaign-model';
import { ConfirmDialog } from './ds/dialog';
import { toast } from './ds/toast';

type Asked = { action: CampaignBulk; ids: string[]; left: number };
const amount = (count: number, noun: string) =>
  `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

const wording: Record<
  CampaignBulk,
  {
    title: (count: number) => string;
    text: string;
    left: (count: number) => string;
    confirm: string;
    done: (count: number) => string;
    failed: string;
  }
> = {
  duplicate: {
    title: (count) => `Duplicate ${amount(count, 'campaign')}?`,
    text: 'You get a draft of each one, with the same email and audience. Nothing is sent.',
    left: () => '',
    confirm: 'Duplicate',
    done: (count) => `${amount(count, 'draft')} added`,
    failed: 'could not be duplicated',
  },
  cancel: {
    title: (count) => `Cancel ${amount(count, 'campaign')}?`,
    text: 'Scheduled campaigns go back to your drafts. A campaign that is going out stops, and emails already on their way still arrive.',
    left: (count) =>
      `${amount(count, 'other campaign')} you selected ${count === 1 ? 'is' : 'are'} not going out, so nothing changes there.`,
    confirm: 'Cancel campaigns',
    done: (count) => `${amount(count, 'campaign')} cancelled`,
    failed: 'could not be cancelled',
  },
  delete: {
    title: (count) => `Delete ${amount(count, 'draft')}?`,
    text: 'They are removed for good. No email has been sent from them.',
    left: (count) =>
      `${amount(count, 'other campaign')} you selected ${count === 1 ? 'is not a draft and stays' : 'are not drafts and stay'}.`,
    confirm: 'Delete drafts',
    done: (count) => `${amount(count, 'draft')} deleted`,
    failed: 'could not be deleted',
  },
};

export function useCampaignBulk(finished: () => void) {
  const [asked, setAsked] = useState<Asked>({ action: 'duplicate', ids: [], left: 0 });
  const [open, setOpen] = useState(false);
  const reload = useCampaignReload();
  const { action, ids, left } = asked;
  const words = wording[action];
  const icon = {
    duplicate: <Copy size={18} aria-hidden="true" />,
    cancel: <CircleX size={18} aria-hidden="true" />,
    delete: undefined,
  }[action];
  return {
    start(action: CampaignBulk, chosen: { id: string; status: string }[]) {
      const ids = chosen.filter(({ status }) => bulkTakes(action, status)).map(({ id }) => id);
      setAsked({ action, ids, left: chosen.length - ids.length });
      setOpen(true);
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={words.title(ids.length)}
        description={[words.text, left > 0 && words.left(left)].filter(Boolean).join(' ')}
        icon={icon}
        confirmLabel={words.confirm}
        confirmVariant={action === 'duplicate' ? 'primary' : undefined}
        cancelLabel={action === 'duplicate' ? undefined : 'Keep them'}
        onConfirm={async () => {
          try {
            const { done, errors } = await runCampaignBulk(action, ids, api);
            if (!done && errors.length) throw new Error(errors[0]);
            if (errors.length)
              toast.info(words.done(done), {
                description: `${errors.length.toLocaleString()} ${words.failed}. ${errors[0]}`,
              });
            else toast.success(words.done(done));
            finished();
          } finally {
            await reload();
          }
        }}
      />
    ),
  };
}

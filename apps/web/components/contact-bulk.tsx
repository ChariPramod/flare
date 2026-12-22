'use client';

import { Ban, ListMinus, ListPlus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { runBulk, type BulkKind, type BulkWork } from '../lib/contact-bulk';
import { messageOf, people, useAudienceReload, useOpen } from './audience-parts';
import type { ContactList } from './contact-import';
import { ConfirmDialog } from './ds/dialog';
import { toast } from './ds/toast';

export type BulkAsk = Omit<BulkWork, 'segment_id'> & { who: string; list?: ContactList };
type Shown = BulkAsk & { count: number };

const wording: Record<
  BulkKind,
  {
    title: (ask: Shown) => string;
    description: (ask: Shown) => string;
    confirm: string;
    done: (count: number, ask: BulkAsk) => string;
  }
> = {
  add_to_segment: {
    title: ({ who, list }) => `Add ${who} to “${list?.name}”?`,
    description: () => 'Anyone who is already in this list stays in it.',
    confirm: 'Add to list',
    done: (count, { list }) =>
      count
        ? `${people(count)} added to ${list?.name}`
        : `Already in ${list?.name}. Nothing changed.`,
  },
  remove_from_segment: {
    title: ({ who, list }) => `Remove ${who} from “${list?.name}”?`,
    description: () => 'They stay in your contacts and in their other lists.',
    confirm: 'Remove from list',
    done: (count, { list }) => `${people(count)} removed from ${list?.name}`,
  },
  unsubscribe: {
    title: ({ who }) => `Unsubscribe ${who}?`,
    description: ({ count }) =>
      count === 1
        ? 'Campaigns will skip this person from now on.'
        : 'Campaigns will skip them from now on. You can only subscribe people again one at a time.',
    confirm: 'Unsubscribe',
    done: (count) =>
      count ? `${people(count)} unsubscribed` : 'Already unsubscribed. Nothing changed.',
  },
  delete: {
    title: ({ who }) => `Delete ${who}?`,
    description: () =>
      'They leave your contacts and all lists, and imports skip them from now on. Results of past campaigns stay.',
    confirm: 'Delete',
    done: (count) => `${people(count)} deleted`,
  },
};

const workOf = ({ kind, ids, filter, list }: BulkAsk): BulkWork => ({
  kind,
  ids,
  filter,
  segment_id: list?.id,
});

export function useContactBulk(finished: () => void) {
  const ask = useOpen<Shown>({ kind: 'delete', ids: [], who: '', count: 0 });
  const [counting, setCounting] = useState(false);
  const [reached, setReached] = useState(0);
  const reload = useAudienceReload();
  const run = async (item: BulkAsk) => {
    setReached(0);
    try {
      const { changed, failed } = await runBulk(workOf(item), api, setReached);
      const text = wording[item.kind].done(changed, item);
      if (failed)
        toast.info(text, { description: `${people(failed)} could not be found anymore.` });
      else toast.success(text);
      finished();
    } finally {
      await reload();
    }
  };
  const start = async (item: BulkAsk) => {
    if (!item.filter) {
      if (item.kind !== 'add_to_segment') return ask.show({ ...item, count: item.ids.length });
      return run(item).catch((error: unknown) =>
        toast.error('The list did not change', { description: messageOf(error) }),
      );
    }
    setCounting(true);
    try {
      const { matched } = await api<{ matched: number }>('platform/contacts/bulk', 'POST', {
        action: item.kind,
        filter: item.filter,
        dry_run: true,
        ...(item.list && { segment_id: item.list.id }),
      });
      setReached(0);
      if (matched) ask.show({ ...item, count: matched, who: people(matched) });
      else {
        toast.success('Nobody matches anymore. Nothing changed.');
        finished();
        await reload();
      }
    } catch (error) {
      toast.error('Nothing changed', { description: messageOf(error) });
    } finally {
      setCounting(false);
    }
  };
  const { kind, filter, count } = ask.item;
  const words = wording[kind];
  const icon = {
    add_to_segment: <ListPlus size={18} aria-hidden="true" />,
    remove_from_segment: <ListMinus size={18} aria-hidden="true" />,
    unsubscribe: <Ban size={18} aria-hidden="true" />,
    delete: undefined,
  }[kind];
  return {
    start,
    counting,
    dialog: (
      <ConfirmDialog
        open={ask.open}
        onOpenChange={(open) => !open && ask.hide()}
        onConfirm={() => run(ask.item)}
        title={words.title(ask.item)}
        description={
          filter && reached > 0
            ? `${reached.toLocaleString('en')} of ${count.toLocaleString('en')} done. Keep this page open.`
            : words.description(ask.item)
        }
        confirmLabel={words.confirm}
        confirmVariant={kind === 'add_to_segment' ? 'primary' : undefined}
        icon={icon}
      />
    ),
  };
}

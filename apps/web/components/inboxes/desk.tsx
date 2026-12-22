'use client';
import { Bot, Keyboard, Pencil, SquarePen, Tags, Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, isMissing, useApi, type Session } from '../../lib/api';
import { Button } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { useDelayed } from '../ds/delayed';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Kbd } from '../ds/kbd';
import { PageHeader } from '../ds/page-header';
import { usePageKey } from '../ds/page-keys';
import { Skeleton } from '../ds/skeleton';
import { TableSearch } from '../ds/table-toolbar';
import { Tab, Tabs, TabsList } from '../ds/tabs';
import { toast } from '../ds/toast';
import { PageTrail } from '../page-trail';
import { useTyped, writeAddress } from '../sending-list';
import { message, NotFound, ProblemBanner } from '../sending-parts';
import { Assistant } from './assistant';
import { Composer } from './composer';
import { Conversation, type Move } from './conversation';
import { inboxPath, threadPath, type DraftSummary, type Inbox, type Listed } from './data';
import styles from './desk.module.css';
import { FilterButton, FilterList } from './filter-button';
import { DeleteInbox, EditInbox, ForwardingSteps, LabelsDialog } from './inbox-dialogs';
import { KeyHelp } from './key-help';
import type { AppliedLabel } from './labels';
import { listNames } from './people';
import list from './thread-list.module.css';
import { DraftRow, ThreadRow } from './thread-row';
import { useThreads } from './use-threads';
import {
  closed,
  filterCount,
  folders,
  noFilters,
  readView,
  searchesWide,
  viewParams,
  type Folder,
  type View,
} from './view';
import { plural } from './words';

type Panel = 'assistant' | 'labels' | 'edit' | 'delete' | 'keys' | null;
type Entry = { id: string; patch: Partial<View> };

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

const narrowPage = '(max-width: 900px)';
const twoPanes = 720;

function useNarrow() {
  const [size, setSize] = useState({ narrow: false, phone: false });
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!root) return;
    const page = matchMedia(narrowPage);
    const measure = () =>
      setSize((now) => {
        const phone = page.matches;
        const narrow = phone || root.clientWidth < twoPanes;
        return now.narrow === narrow && now.phone === phone ? now : { narrow, phone };
      });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(root);
    page.addEventListener('change', measure);
    return () => {
      watch.disconnect();
      page.removeEventListener('change', measure);
    };
  }, [root]);
  return { ...size, root: setRoot };
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`);
const allRows = () => [...document.querySelectorAll<HTMLElement>('[data-row]')];

function moveFocus(by: number) {
  const rows = allRows();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + by))]?.focus();
}

export function InboxDesk({ id, writable }: { id: string; writable: boolean }) {
  const inbox = useApi<Inbox>(inboxPath(id), 5000);
  const waiting = useDelayed(!inbox.data && !inbox.error);
  if (inbox.data)
    return (
      <Desk
        inbox={inbox.data}
        error={inbox.error}
        retry={() => void inbox.refetch()}
        writable={writable}
      />
    );
  if (inbox.error)
    return (
      <div className={styles.desk}>
        <NotFound
          title={
            isMissing(inbox.error)
              ? 'This inbox does not exist any more'
              : 'The inbox could not be loaded'
          }
          error={inbox.error}
          back={{ label: 'All inboxes', href: '/inboxes' }}
          onRetry={() => void inbox.refetch()}
          busy={inbox.isFetching}
        />
      </div>
    );
  return (
    <div className={styles.desk} aria-busy="true">
      {waiting && (
        <>
          <div className={styles.waitingHead}>
            <Skeleton width={180} height={28} />
            <Skeleton shape="text" width={260} />
          </div>
          <div className={styles.panes}>
            <div className={styles.list}>
              <RowsSkeleton />
            </div>
            <div className={styles.card} />
          </div>
          <span role="status" className="visually-hidden">
            Loading the inbox
          </span>
        </>
      )}
    </div>
  );
}

function RowsSkeleton() {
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

function Desk({
  inbox,
  error,
  retry,
  writable,
}: {
  inbox: Inbox;
  error: unknown;
  retry: () => void;
  writable: boolean;
}) {
  const router = useRouter();
  const client = useQueryClient();
  const params = useSearchParams();
  const view = readView(params);
  const { narrow, phone, root } = useNarrow();
  const [panel, setPanel] = useState<Panel>(null);
  const [fresh, setFresh] = useState({ count: 0, id: '' });
  const [spot, setSpot] = useState(0);
  const scrolled = useRef(0);
  const labels = useApi<Listed<AppliedLabel>>(`${inboxPath(inbox.id)}/labels?limit=100`, 30000);
  const stored = useApi<Listed<DraftSummary>>(`${inboxPath(inbox.id)}/drafts?limit=100`, 5000);
  const me = useApi<Session>('session').data?.user.id;
  const known = labels.data?.data ?? [];
  const drafts = stored.data?.data;
  const toApprove = drafts?.filter((draft) => draft.needs_approval) ?? [];
  const own = drafts?.filter((draft) => !draft.needs_approval) ?? [];
  const [local, domain] = inbox.email_address.split('@');
  const drafting = view.folder === 'approve' || view.folder === 'drafts';
  const threads = useThreads(inbox.id, view, !drafting);
  const ours = [inbox.email_address, inbox.receiving_address];
  const [typed, type] = useTyped(view.q, (q) => go({ q }, 'replace'));

  const go = (patch: Partial<View>, how: 'push' | 'replace' = 'push') =>
    writeAddress('', viewParams(patch), how);
  const hrefOf = (patch: Partial<View>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(viewParams({ ...view, ...patch })))
      if (value) query.set(key, value);
    return `/inboxes/${inbox.id}${query.size ? `?${query}` : ''}`;
  };
  const composing = view.write === 'new' && !view.thread;
  const showing = view.thread ? 'thread' : composing ? 'write' : 'list';

  const draftEntry = (draft: DraftSummary): Entry => ({
    id: draft.id,
    patch: draft.thread_id
      ? {
          ...closed,
          thread: draft.thread_id,
          ...(!draft.needs_approval && {
            write: 'reply',
            email: draft.reply_to_email_id ?? '',
          }),
        }
      : { ...closed, write: 'new', draft: draft.id },
  });
  const listed = drafting ? (view.folder === 'approve' ? toApprove : own) : [];
  const entries: Entry[] = drafting
    ? listed.map(draftEntry)
    : (threads.rows ?? []).map((thread) => ({
        id: thread.id,
        patch: { ...closed, thread: thread.id, email: thread.matched_email_id ?? '' },
      }));
  const isCurrent = ({ patch }: Entry) =>
    patch.thread ? patch.thread === view.thread : Boolean(view.draft) && patch.draft === view.draft;
  const found = entries.findIndex(isCurrent);
  if (found >= 0 && found !== spot) setSpot(found);
  const next = found >= 0 ? entries[found + 1] : entries[spot];
  const previous = found >= 0 ? entries[found - 1] : entries[Math.max(0, spot - 1)];

  const open = (entry: Entry, how: 'push' | 'replace' = 'push') => {
    if (narrow && showing === 'list') scrolled.current = window.scrollY;
    go(entry.patch, how);
  };
  const step = (by: 1 | -1) => {
    if (showing === 'list') return moveFocus(by);
    const entry = by > 0 ? next : previous;
    if (!entry) return;
    const row = rowOf(entry.id);
    row?.scrollIntoView({ block: 'nearest' });
    if (document.activeElement?.closest('[data-row]')) row?.focus();
    open(entry, 'replace');
  };
  const back = () => go(closed);
  const compose = () => {
    setFresh({ count: fresh.count + 1, id: '' });
    go({ ...closed, write: 'new' });
  };

  const left = view.thread || view.draft;
  const before = useRef(left);
  useEffect(() => {
    const from = before.current;
    before.current = left;
    if (!from || left) return;
    if (narrow) window.scrollTo({ top: scrolled.current });
    if (document.activeElement === document.body) rowOf(from)?.focus({ preventScroll: true });
  }, [left, narrow]);
  useEffect(() => {
    if (narrow && left) window.scrollTo({ top: 0 });
  }, [left, narrow]);

  const move = async (thread: string, { from, folder, done }: Move) => {
    const stays = searchesWide(view) && ['inbox', 'archive', 'sent'].includes(folder);
    if (!stays) threads.hide(thread);
    const after = found >= 0 ? (entries[found + 1] ?? entries[found - 1]) : entries[spot];
    if (!stays) {
      if (narrow || !after) go(closed, 'replace');
      else open(after, 'replace');
    }
    const path = threadPath(inbox.id, thread);
    const refresh = () => client.invalidateQueries({ queryKey: ['api'] });
    const origin = from === 'sent' ? 'inbox' : from;
    try {
      await api(path, 'PATCH', { folder });
      void refresh();
      toast.success(done, {
        action: {
          label: 'Undo',
          onClick: () => {
            threads.show(thread);
            api(path, 'PATCH', { folder: origin }).then(refresh, (reason) =>
              toast.error('It was not moved back', { description: message(reason) }),
            );
          },
        },
      });
    } catch (reason) {
      threads.show(thread);
      toast.error('It was not moved', { description: message(reason) });
    }
  };

  usePageKey('j', () => step(1));
  usePageKey('k', () => step(-1));
  usePageKey('?', () => setPanel('keys'));
  usePageKey(writable ? 'n' : undefined, compose);
  usePageKey(showing === 'list' ? undefined : 'Escape', back);
  const arrows = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    moveFocus(event.key === 'ArrowDown' ? 1 : -1);
  };

  const filters = filterCount(view);
  const looking = Boolean(view.q) || filters > 0;
  const rows = drafting ? undefined : threads.rows;
  const untouched =
    view.folder === 'inbox' &&
    showing === 'list' &&
    !looking &&
    !inbox.last_received &&
    rows?.length === 0;
  const counts: Partial<Record<Folder, number>> = {
    inbox: inbox.unread,
    approve: toApprove.length,
    drafts: own.length,
  };
  const clear = () => {
    type('');
    go({ q: '', ...noFilters }, 'replace');
  };

  let content: ReactNode;
  if (drafting) {
    if (!drafts && stored.error)
      content = (
        <Failed
          title="The drafts could not be loaded"
          error={stored.error}
          busy={stored.isFetching}
          onRetry={() => void stored.refetch()}
        />
      );
    else if (!drafts) content = <RowsSkeleton />;
    else if (!listed.length) content = <Nothing folder={view.folder} />;
    else
      content = (
        <ul className={list.list}>
          {listed.map((draft) => {
            const entry = draftEntry(draft);
            return (
              <DraftRow
                key={draft.id}
                draft={draft}
                me={me}
                href={hrefOf(entry.patch)}
                selected={isCurrent(entry)}
                onOpen={() => open(entry)}
              />
            );
          })}
        </ul>
      );
  } else if (!rows)
    content = threads.error ? (
      <Failed
        title="The conversations could not be loaded"
        error={threads.error}
        busy={threads.fetching}
        onRetry={threads.retry}
      />
    ) : (
      <RowsSkeleton />
    );
  else if (!rows.length && !threads.more)
    content = looking ? (
      <EmptyState
        kind="no-results"
        size="compact"
        title={view.q ? `Nothing found for “${view.q}”` : 'Nothing matches these filters'}
        action={
          <Button size="sm" variant="outline" onClick={clear}>
            {view.q ? 'Clear the search' : 'Clear filters'}
          </Button>
        }
      >
        {view.q
          ? 'Search looks at the beginning of each word: “ord” finds “order”, “der” does not.'
          : null}
      </EmptyState>
    ) : (
      <Nothing folder={view.folder} />
    );
  else
    content = (
      <>
        <ul className={list.list} data-stale={threads.stale || undefined}>
          {rows.map((thread, index) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              ours={ours}
              href={hrefOf(entries[index]!.patch)}
              selected={thread.id === view.thread}
              arrived={threads.arrived.has(thread.id)}
              waiting={toApprove.some((draft) => draft.thread_id === thread.id)}
              showFolder={searchesWide(view) && thread.folder !== view.folder}
              onOpen={() => open(entries[index]!)}
            />
          ))}
        </ul>
        {(threads.more || threads.loadingMore) && (
          <div className={list.more}>
            <Button
              size="sm"
              variant="outline"
              loading={threads.loadingMore}
              onClick={threads.more}
            >
              Show older
            </Button>
          </div>
        )}
      </>
    );

  return (
    <div
      ref={root}
      className={styles.desk}
      data-narrow={narrow || undefined}
      data-showing={showing}
    >
      <PageTrail items={[{ label: inbox.name }]} />
      <div className={styles.top}>
        <PageHeader
          title={inbox.name}
          description={
            <span className={styles.address}>
              <span>
                {local}@<wbr />
                {domain}
              </span>
              <CopyButton value={inbox.email_address} label="Copy the address" size="xs" />
            </span>
          }
          back={phone ? { label: 'Inboxes', href: '/inboxes' } : undefined}
          primary={
            writable
              ? {
                  label: 'New message',
                  icon: <SquarePen size={16} />,
                  shortcut: 'N',
                  onSelect: compose,
                }
              : undefined
          }
          actions={[
            { label: 'Assistant', icon: <Bot size={16} />, onSelect: () => setPanel('assistant') },
            { label: 'Labels', icon: <Tags size={16} />, onSelect: () => setPanel('labels') },
            ...(writable
              ? [
                  {
                    label: 'Edit inbox',
                    icon: <Pencil size={16} />,
                    onSelect: () => setPanel('edit'),
                  },
                ]
              : []),
            {
              label: 'Keyboard shortcuts',
              icon: <Keyboard size={16} />,
              shortcut: '?',
              onSelect: () => setPanel('keys'),
            },
            ...(writable
              ? [
                  {
                    label: 'Delete inbox',
                    icon: <Trash2 size={16} />,
                    danger: true,
                    onSelect: () => setPanel('delete'),
                  },
                ]
              : []),
          ]}
          tabs={
            <Tabs
              value={view.folder}
              onValueChange={(folder) => go({ ...closed, folder: folder as Folder })}
            >
              <TabsList label="Folders">
                {folders
                  .filter(
                    ([name]) => name !== 'approve' || toApprove.length || view.folder === name,
                  )
                  .map(([name, label]) => (
                    <Tab key={name} value={name} count={counts[name] || undefined}>
                      {label}
                    </Tab>
                  ))}
              </TabsList>
            </Tabs>
          }
        />
        <ProblemBanner
          title="Refresh failed, showing the last loaded mail"
          error={error ?? (rows ? threads.error : undefined)}
          onRetry={() => {
            retry();
            threads.retry();
          }}
        />
      </div>
      {untouched ? (
        <div className={styles.first}>
          <EmptyState
            picture={<EmptyPicture name="campaigns" />}
            title="Waiting for the first mail"
            action={<CopyButton labelled value={inbox.email_address} label="Copy the address" />}
          >
            Write to {inbox.email_address} from any mailbox. It appears here within seconds.
          </EmptyState>
          {inbox.receiving_address && (
            <div className={styles.forwarding}>
              <p>This address keeps its own mailbox. Set up forwarding there:</p>
              <ForwardingSteps from={inbox.email_address} to={inbox.receiving_address} />
            </div>
          )}
        </div>
      ) : (
        <div className={styles.panes}>
          <section aria-label="Conversations" className={styles.list}>
            {!drafting && (
              <div className={styles.tools}>
                <TableSearch
                  value={typed}
                  onValueChange={type}
                  label="Search mail"
                  loading={Boolean(view.q) && threads.stale}
                />
                <FilterButton
                  view={view}
                  labels={known}
                  onChange={(patch) => go(patch, 'replace')}
                />
              </div>
            )}
            {!drafting && (
              <FilterList view={view} labels={known} onChange={(patch) => go(patch, 'replace')} />
            )}
            <div className={styles.rows} onKeyDown={arrows}>
              {content}
            </div>
          </section>
          <section aria-label={composing ? 'New message' : 'Conversation'} className={styles.card}>
            {view.thread ? (
              <Conversation
                key={view.thread}
                inbox={inbox}
                view={view}
                labels={known}
                drafts={drafts ?? (stored.error ? [] : undefined)}
                writable={writable}
                narrow={narrow}
                position={{ previous: Boolean(previous), next: Boolean(next) }}
                go={go}
                onBack={back}
                onMove={(thread, to) => void move(thread, to)}
                onStep={step}
                onManageLabels={() => setPanel('labels')}
              />
            ) : composing && writable ? (
              <Composer
                key={view.draft && view.draft !== fresh.id ? view.draft : `blank-${fresh.count}`}
                inbox={inbox}
                write="new"
                draft={view.draft}
                onWrite={() => undefined}
                onDraft={(draft) => {
                  setFresh({ ...fresh, id: draft });
                  go({ draft }, 'replace');
                }}
                onClose={back}
                onSent={(to) => {
                  toast.success(`Sent to ${listNames(to, ours, 'us')}`);
                  go(closed, 'replace');
                }}
              />
            ) : (
              <div className={styles.idle}>
                <p>
                  {inbox.unread
                    ? `${plural(inbox.unread, 'unread conversation')}`
                    : 'Choose a conversation'}
                </p>
                <p className={styles.hint}>
                  <Kbd variant="boxed">J</Kbd>
                  <Kbd variant="boxed">K</Kbd> to move, <Kbd variant="boxed">↵</Kbd> to open,{' '}
                  <Kbd variant="boxed">?</Kbd> for all keys
                </p>
              </div>
            )}
          </section>
        </div>
      )}
      <Assistant
        inbox={inbox}
        labels={known}
        writable={writable}
        open={panel === 'assistant'}
        onOpenChange={(on) => setPanel(on ? 'assistant' : null)}
      />
      <LabelsDialog
        inbox={inbox.id}
        labels={known}
        writable={writable}
        open={panel === 'labels'}
        onOpenChange={(on) => setPanel(on ? 'labels' : null)}
      />
      <EditInbox
        inbox={inbox}
        open={panel === 'edit'}
        onOpenChange={(on) => setPanel(on ? 'edit' : null)}
      />
      <DeleteInbox
        inbox={inbox}
        open={panel === 'delete'}
        onOpenChange={(on) => setPanel(on ? 'delete' : null)}
        onDeleted={() => router.replace('/inboxes')}
      />
      <KeyHelp
        writable={writable}
        open={panel === 'keys'}
        onOpenChange={(on) => setPanel(on ? 'keys' : null)}
      />
    </div>
  );
}

function Nothing({ folder }: { folder: Folder }) {
  const [title, words] = empties[folder];
  return (
    <EmptyState size="compact" title={title}>
      {words}
    </EmptyState>
  );
}

function Failed({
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

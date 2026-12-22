'use client';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Ellipsis,
  Forward,
  Inbox as InboxIcon,
  MailWarning,
  MailX,
  Reply,
  ReplyAll,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, isMissing, useApi, type Session } from '../../lib/api';
import { Button, IconButton } from '../ds/button';
import { useDelayed } from '../ds/delayed';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ds/menu';
import { usePageKey } from '../ds/page-keys';
import { Skeleton, SkeletonText } from '../ds/skeleton';
import { toast } from '../ds/toast';
import { Tooltip } from '../ds/tooltip';
import { message, ProblemBanner } from '../sending-parts';
import { PendingDraft } from './approval';
import { AssignMenu } from './assign-menu';
import { Composer } from './composer';
import styles from './conversation.module.css';
import {
  threadPath,
  type DraftSummary,
  type Email,
  type Inbox,
  type Listed,
  type MailFolder,
  type ThreadDetail,
} from './data';
import { LabelChip } from './label-chip';
import { LabelMenu, useLabelling } from './label-menu';
import type { AppliedLabel } from './labels';
import { Message, trouble } from './message';
import { answerTo, listNames, readPerson } from './people';
import { PersonLinks } from './person-links';
import type { View, Write } from './view';
import { plural } from './words';

export type Move = { from: MailFolder; folder: MailFolder; done: string };
const manyEmails = 6;
const left = 'left unread';

function Action({
  label,
  shortcut,
  onPress,
  disabled,
  children,
}: {
  label: string;
  shortcut?: string;
  onPress: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label} shortcut={shortcut} side="bottom">
      <IconButton
        label={label}
        size="sm"
        aria-keyshortcuts={shortcut}
        disabled={disabled}
        onClick={onPress}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}

export function ConversationSkeleton() {
  const shown = useDelayed(true);
  return (
    <div className={styles.waiting} data-shown={shown || undefined} aria-busy="true">
      <Skeleton width="52%" height={22} />
      {[4, 3].map((lines) => (
        <div key={lines} className={styles.waitingMail}>
          <Skeleton width={28} height={28} />
          <span>
            <Skeleton shape="text" width="34%" />
            <SkeletonText lines={lines} />
          </span>
        </div>
      ))}
      <span role="status" className="visually-hidden">
        {shown ? 'Loading the conversation' : ''}
      </span>
    </div>
  );
}

export function Conversation({
  inbox,
  view,
  labels,
  drafts,
  writable,
  narrow,
  position,
  go,
  onBack,
  onMove,
  onStep,
  onManageLabels,
}: {
  inbox: Inbox;
  view: View;
  labels: AppliedLabel[];
  drafts: DraftSummary[] | undefined;
  writable: boolean;
  narrow: boolean;
  position: { previous: boolean; next: boolean };
  go: (patch: Partial<View>, how?: 'push' | 'replace') => void;
  onBack: () => void;
  onMove: (thread: string, move: Move) => void;
  onStep: (by: 1 | -1) => void;
  onManageLabels: () => void;
}) {
  const client = useQueryClient();
  const path = threadPath(inbox.id, view.thread);
  const thread = useApi<ThreadDetail>(path, 10000);
  const list = useApi<Listed<Email>>(`${path}/emails?limit=100`, 5000);
  const emails = list.data?.data;
  const ours = [inbox.email_address, inbox.receiving_address];
  const label = useLabelling(inbox.id, view.thread);
  const me = useApi<Session>('session').data?.user.id;
  const [assigning, setAssigning] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [everything, setEverything] = useState(false);
  const [unread, setUnread] = useState<ReadonlySet<string>>();
  const heading = useRef<HTMLHeadingElement>(null);
  const reading = useRef('');
  if (emails && !unread)
    setUnread(new Set(emails.filter((email) => !email.read).map((email) => email.id)));

  const approving = view.folder === 'approve' && !view.write;
  const loaded = Boolean(emails && thread.data);
  const last = emails?.at(-1);
  const unseen = emails?.filter((email) => !email.read).at(-1)?.id;
  useEffect(() => {
    if (!writable || !unseen) return;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      if (reading.current === unseen || reading.current === left) return;
      reading.current = unseen;
      api(path, 'PATCH', { read: true }).then(
        () => client.invalidateQueries({ queryKey: ['api'] }),
        () => undefined,
      );
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [writable, unseen, path, client]);
  useEffect(() => {
    if (narrow || document.activeElement === document.body)
      heading.current?.focus({ preventScroll: true });
  }, [narrow, loaded]);

  const inbound = emails?.filter((email) => email.direction === 'inbound').at(-1);
  const answered = emails?.find((email) => email.id === view.email) ?? inbound ?? last;
  const everyone = answered ? answerTo(answered, ours).others.length > 0 : false;
  const waiting = drafts?.filter((draft) => draft.thread_id === view.thread) ?? [];
  const write = (mode: Write, email = '') =>
    go({ write: mode, email }, view.write ? 'replace' : 'push');
  const start = (mode: Write) => {
    if (writable && answered) write(mode, view.email);
  };
  const folder = thread.data?.folder;
  const filed = folder === 'archive' || folder === 'spam' || folder === 'trash';
  const move = (next: Omit<Move, 'from'>) => {
    if (writable && folder) onMove(view.thread, { ...next, from: folder });
  };
  const file = () =>
    move(
      filed
        ? { folder: 'inbox', done: 'Moved to the inbox' }
        : { folder: 'archive', done: 'Archived' },
    );
  const markUnread = async () => {
    if (!writable || !thread.data) return;
    reading.current = left;
    try {
      await api(path, 'PATCH', { read: false });
      void client.invalidateQueries({ queryKey: ['api'] });
      onBack();
    } catch (error) {
      toast.error('It was not marked as unread', { description: message(error) });
    }
  };
  const typing = Boolean(view.write);
  usePageKey(typing ? undefined : 'r', () => start('reply'));
  usePageKey(typing || !everyone ? undefined : 'a', () => start('all'));
  usePageKey(typing ? undefined : 'f', () => start('forward'));
  usePageKey('e', file);
  usePageKey('u', () => void markUnread());
  usePageKey('i', () => writable && setAssigning(true));
  usePageKey('l', () => writable && setLabelling(true));
  usePageKey('#', () => {
    if (folder !== 'trash') move({ folder: 'trash', done: 'Moved to the trash' });
  });

  if (!emails || !thread.data) {
    const error = list.error ?? thread.error;
    return (
      <div className={styles.root} data-narrow={narrow || undefined}>
        {(narrow || !error) && (
          <div className={styles.bar}>
            <Back onBack={onBack} />
          </div>
        )}
        {error ? (
          <EmptyState
            kind="failure"
            picture={<EmptyPicture name={isMissing(error) ? 'search' : 'events'} />}
            title={
              isMissing(error)
                ? 'This conversation is not here any more'
                : 'The conversation could not be loaded'
            }
            action={
              isMissing(error) ? (
                <Button size="sm" variant="outline" onClick={onBack}>
                  Back to the list
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  loading={list.isFetching || thread.isFetching}
                  onClick={() => {
                    void list.refetch();
                    void thread.refetch();
                  }}
                >
                  Retry
                </Button>
              )
            }
          >
            {isMissing(error) ? 'It was deleted, or the link is wrong.' : message(error)}
          </EmptyState>
        ) : (
          <ConversationSkeleton />
        )}
      </div>
    );
  }

  const isOpen = (email: Email) =>
    toggled[email.id] ??
    (email.id === last?.id || email.id === view.email || Boolean(unread?.has(email.id)));
  const folded = emails.length > manyEmails && !everything;
  const middle = folded ? emails.slice(1, -2) : [];
  const hidden = middle.some((email) => isOpen(email) || trouble(email)) ? 0 : middle.length;
  const shown = hidden ? [emails[0]!, ...emails.slice(-2)] : emails;
  const target = view.write && view.write !== 'new' && answered;
  const written = target
    ? waiting.find((draft) => draft.reply_to_email_id === target.id)
    : undefined;
  const cards = waiting.filter(
    (draft) => !target || view.write === 'forward' || draft.id !== written?.id,
  );
  const sent = (to: string[]) => {
    go({ write: '', email: '' }, 'replace');
    toast.success(`Sent to ${listNames(to, ours, 'us')}`);
  };
  return (
    <div
      className={styles.root}
      data-narrow={narrow || undefined}
      data-writing={target ? '' : undefined}
    >
      <div className={styles.reading}>
        <div className={styles.bar}>
          <Back onBack={onBack} />
          {writable && (
            <>
              <Action label={filed ? 'Move to the inbox' : 'Archive'} shortcut="E" onPress={file}>
                {filed ? (
                  <InboxIcon size={16} aria-hidden="true" />
                ) : (
                  <Archive size={16} aria-hidden="true" />
                )}
              </Action>
              {folder !== 'trash' && (
                <Action
                  label="Move to the trash"
                  shortcut="#"
                  onPress={() => move({ folder: 'trash', done: 'Moved to the trash' })}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Action>
              )}
              <AssignMenu
                inbox={inbox.id}
                thread={view.thread}
                assignee={thread.data.assignee}
                open={assigning}
                onOpenChange={setAssigning}
              />
              <LabelMenu
                inbox={inbox.id}
                thread={view.thread}
                labels={labels}
                applied={thread.data.labels}
                open={labelling}
                onOpenChange={setLabelling}
                onManage={onManageLabels}
              />
              <Menu>
                <MenuTrigger asChild>
                  <IconButton label="More for this conversation" size="sm">
                    <Ellipsis size={16} aria-hidden="true" />
                  </IconButton>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem
                    icon={<MailWarning size={16} />}
                    shortcut="U"
                    onSelect={() => void markUnread()}
                  >
                    Mark as unread
                  </MenuItem>
                  {folder !== 'spam' && (
                    <MenuItem
                      icon={<MailX size={16} />}
                      onSelect={() => move({ folder: 'spam', done: 'Moved to spam' })}
                    >
                      Move to spam
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            </>
          )}
          <span className={styles.space} />
          <Action
            label="Previous conversation"
            shortcut="K"
            disabled={!position.previous}
            onPress={() => onStep(-1)}
          >
            <ChevronUp size={16} aria-hidden="true" />
          </Action>
          <Action
            label="Next conversation"
            shortcut="J"
            disabled={!position.next}
            onPress={() => onStep(1)}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </Action>
        </div>
        <div className={styles.scroll}>
          <header className={styles.head}>
            <h2 ref={heading} tabIndex={-1} className={styles.title}>
              {thread.data.subject || '(No subject)'}
            </h2>
            {inbound && (
              <PersonLinks
                inbox={inbox.id}
                email={inbound.id}
                address={readPerson(inbound.from).address}
              />
            )}
            {thread.data.assignee && (
              <p className={styles.assigned}>
                Assigned to {thread.data.assignee.id === me ? 'you' : thread.data.assignee.name}
              </p>
            )}
            {thread.data.labels.length > 0 && (
              <div className={styles.labels}>
                {thread.data.labels.map((applied) => (
                  <LabelChip
                    key={applied.id}
                    label={applied}
                    onRemove={writable ? () => void label(applied, false) : undefined}
                  />
                ))}
              </div>
            )}
            {folder === 'trash' && (
              <p className={styles.note}>
                In the trash. Conversations here are deleted for good after 30 days.
              </p>
            )}
            {folder === 'spam' && (
              <p className={styles.note}>In spam. Do not open its links or files.</p>
            )}
          </header>
          <ProblemBanner
            title="Refresh failed, showing the last loaded emails"
            error={list.error ?? thread.error}
            busy={list.isFetching}
            onRetry={() => void list.refetch()}
          />
          {shown.map((email, index) => (
            <div key={email.id} className={styles.mail}>
              {hidden > 0 && index === 1 && (
                <button
                  type="button"
                  className={styles.earlier}
                  onClick={() => setEverything(true)}
                >
                  <span>{plural(hidden, 'earlier email')}</span>
                </button>
              )}
              <Message
                email={email}
                ours={ours}
                open={isOpen(email)}
                only={emails.length === 1}
                onToggle={() => setToggled({ ...toggled, [email.id]: !isOpen(email) })}
                onWrite={writable ? (mode) => write(mode, email.id) : undefined}
              />
            </div>
          ))}
          {list.data?.has_more && (
            <p className={styles.note}>The first 100 emails of this conversation are shown.</p>
          )}
          {cards.map((draft) => (
            <PendingDraft
              key={draft.id}
              inbox={inbox.id}
              summary={draft}
              ours={ours}
              writable={writable}
              reveal={approving && draft.needs_approval}
              onEdit={() => write('reply', draft.reply_to_email_id ?? '')}
              onSent={() => sent(draft.to)}
            />
          ))}
        </div>
        {writable && !target && (
          <div className={styles.answer}>
            <Button
              size="sm"
              variant={cards.some((draft) => draft.needs_approval) ? 'outline' : 'primary'}
              shortcut={narrow ? undefined : 'R'}
              leading={<Reply size={16} aria-hidden="true" />}
              onClick={() => start('reply')}
            >
              Reply
            </Button>
            {everyone && (
              <Button
                size="sm"
                variant="outline"
                shortcut={narrow ? undefined : 'A'}
                leading={<ReplyAll size={16} aria-hidden="true" />}
                onClick={() => start('all')}
              >
                Reply to all
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              shortcut={narrow ? undefined : 'F'}
              leading={<Forward size={16} aria-hidden="true" />}
              onClick={() => start('forward')}
            >
              Forward
            </Button>
          </div>
        )}
      </div>
      {writable && target && drafts && (
        <div className={styles.writing}>
          <Composer
            key={`${target.id}${view.write === 'forward' ? ':forward' : ''}`}
            inbox={inbox}
            write={view.write as Write}
            answer={{ thread: view.thread, email: target }}
            stored={written}
            onWrite={(mode) => go({ write: mode })}
            onDraft={() => undefined}
            onClose={() => go({ write: '', email: '' })}
            onSent={sent}
          />
        </div>
      )}
    </div>
  );
}

export function Back({ onBack }: { onBack: () => void }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className={styles.back}
      leading={<ChevronLeft size={16} aria-hidden="true" />}
      onClick={onBack}
    >
      Back
    </Button>
  );
}

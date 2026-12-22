import { CornerUpLeft, Paperclip } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { date } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { Badge } from '../ds/badge';
import live from '../ds/live-rows.module.css';
import type { DraftSummary, MailFolder, Thread } from './data';
import { LabelChip } from './label-chip';
import { counterpart, readPerson } from './people';
import styles from './thread-list.module.css';
import { mailTime } from './words';

const places: Record<MailFolder, string> = {
  inbox: 'Inbox',
  archive: 'Archive',
  spam: 'Spam',
  sent: 'Sent',
  trash: 'Trash',
};

export function ListRow({
  id,
  href,
  selected,
  unread = false,
  arrived = false,
  name,
  at,
  onOpen,
  children,
}: {
  id: string;
  href: string;
  selected: boolean;
  unread?: boolean;
  arrived?: boolean;
  name: string;
  at: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <li className={live.row} data-live={arrived ? 'arrived' : undefined}>
      <div className={`${live.clip} ${styles.clip}`}>
        <Link
          href={href}
          data-row={id}
          data-unread={unread || undefined}
          aria-current={selected ? 'true' : undefined}
          className={styles.row}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpen();
          }}
        >
          {arrived && <span className={live.tint} aria-hidden="true" />}
          <Avatar name={name} size="md" decorative className={styles.face} />
          <span className={styles.words}>{children}</span>
          <time dateTime={at} title={date(at)} className={styles.time}>
            {mailTime(at)}
          </time>
          {unread && <span className={styles.dot} aria-hidden="true" />}
        </Link>
      </div>
    </li>
  );
}

export function ThreadRow({
  thread,
  ours,
  href,
  selected,
  arrived,
  waiting,
  showFolder,
  onOpen,
}: {
  thread: Thread;
  ours: (string | null)[];
  href: string;
  selected: boolean;
  arrived: boolean;
  waiting: boolean;
  showFolder: boolean;
  onOpen: () => void;
}) {
  const { person, answered, others } = counterpart(thread, ours);
  const marks = waiting || thread.has_draft || thread.labels.length > 0 || showFolder;
  return (
    <ListRow
      id={thread.id}
      href={href}
      selected={selected}
      unread={!thread.read}
      arrived={arrived}
      name={person.name}
      at={thread.received_at}
      onOpen={onOpen}
    >
      {!thread.read && <span className="visually-hidden">Unread. </span>}
      <span className={styles.name}>
        <span title={person.address} className={styles.nameText}>
          {person.name}
          {others > 0 && ` +${others}`}
        </span>
        {thread.email_count > 1 && (
          <span className={styles.count} title={`${thread.email_count} emails`}>
            {thread.email_count.toLocaleString()}
          </span>
        )}
      </span>
      <span className={styles.subject}>
        {answered && <CornerUpLeft size={14} role="img" aria-label="You answered last" />}
        <span className={styles.subjectText}>{thread.subject || '(No subject)'}</span>
        {thread.has_attachment && <Paperclip size={14} role="img" aria-label="Has files" />}
      </span>
      {marks && (
        <span className={styles.marks}>
          {waiting ? (
            <Badge tone="amber">Needs approval</Badge>
          ) : (
            thread.has_draft && <Badge>Draft</Badge>
          )}
          {showFolder && <Badge variant="outline">{places[thread.folder]}</Badge>}
          {thread.labels.slice(0, 2).map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
          {thread.labels.length > 2 && (
            <span
              className={styles.count}
              title={thread.labels
                .slice(2)
                .map((label) => label.name)
                .join(', ')}
            >
              +{thread.labels.length - 2}
            </span>
          )}
        </span>
      )}
    </ListRow>
  );
}

export function DraftRow({
  draft,
  href,
  selected,
  onOpen,
}: {
  draft: DraftSummary;
  href: string;
  selected: boolean;
  onOpen: () => void;
}) {
  const first = draft.to[0];
  const name = first ? readPerson(first).name : 'Nobody yet';
  return (
    <ListRow
      id={draft.id}
      href={href}
      selected={selected}
      name={name}
      at={draft.updated_at}
      onOpen={onOpen}
    >
      <span className={styles.name}>
        <span className={styles.nameText}>
          {name}
          {draft.to.length > 1 && ` +${draft.to.length - 1}`}
        </span>
      </span>
      <span className={styles.subject}>
        <span className={styles.subjectText}>
          {draft.snippet || draft.subject || 'Nothing written yet'}
        </span>
        {draft.attachments.length > 0 && <Paperclip size={14} role="img" aria-label="Has files" />}
      </span>
    </ListRow>
  );
}

'use client';
import {
  Download,
  Ellipsis,
  Forward,
  Paperclip,
  Reply,
  ReplyAll,
  SquareArrowOutUpRight,
} from 'lucide-react';
import { useState } from 'react';
import { api, date } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { IconButton } from '../ds/button';
import { formatBytes } from '../ds/files';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { Spinner } from '../ds/spinner';
import { toast } from '../ds/toast';
import { message as words } from '../sending-parts';
import type { Email, Listed, MailFile } from './data';
import { MailBody } from './mail-body';
import styles from './message.module.css';
import { listNames, readPerson } from './people';
import { mailTime, splitQuote } from './words';
import type { Write } from './view';
import { useRouter } from 'next/navigation';

type Stored = { id: string; filename: string | null; download_url: string };

async function downloadUrl(email: Email, file: MailFile) {
  if (email.direction === 'inbound')
    return (await api<Stored>(`platform/emails/receiving/${email.id}/attachments/${file.id}`))
      .download_url;
  const stored = await api<Listed<Stored>>(`platform/emails/${email.id}/attachments?limit=100`);
  const found =
    stored.data.find(({ id }) => id === file.id) ??
    stored.data.find(({ filename }) => filename === file.filename);
  if (!found) throw new Error('This file is no longer stored.');
  return found.download_url;
}

function FileButton({ email, file }: { email: Email; file: MailFile }) {
  const [busy, setBusy] = useState(false);
  const name = file.filename || 'Unnamed file';
  const save = async () => {
    setBusy(true);
    try {
      const link = document.createElement('a');
      link.href = await downloadUrl(email, file);
      link.rel = 'noopener noreferrer';
      link.click();
    } catch (error) {
      toast.error(`${name} could not be downloaded`, { description: words(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      aria-label={`Download ${name}`}
      aria-busy={busy || undefined}
      disabled={busy}
      className={styles.file}
      onClick={() => void save()}
    >
      <span className={styles.fileIcon}>
        {busy ? <Spinner size={16} label={null} /> : <Paperclip size={16} aria-hidden="true" />}
      </span>
      <span title={name} className={styles.fileName}>
        {name}
      </span>
      {file.size !== null && <span className={styles.fileSize}>{formatBytes(file.size)}</span>}
      <Download size={14} aria-hidden="true" className={styles.fileArrow} />
    </button>
  );
}

export function Message({
  email,
  ours,
  open,
  only,
  onToggle,
  onWrite,
}: {
  email: Email;
  ours: (string | null)[];
  open: boolean;
  only: boolean;
  onToggle: () => void;
  onWrite?: (write: Exclude<Write, 'new'>) => void;
}) {
  const router = useRouter();
  const sender = readPerson(email.from);
  const sent = email.direction === 'outbound';
  const when = (
    <time dateTime={email.received_at} title={date(email.received_at)} className={styles.when}>
      {open ? date(email.received_at) : mailTime(email.received_at)}
    </time>
  );
  const face = <Avatar name={sender.name} size="md" decorative />;
  if (!open)
    return (
      <article aria-label={`Email from ${sender.name}`} className={styles.message}>
        <button type="button" aria-expanded={false} className={styles.folded} onClick={onToggle}>
          {face}
          <span className={styles.foldedName}>{sender.name}</span>
          <span className={styles.preview}>
            {splitQuote(email.text, email.reply_text).own.slice(0, 200) || 'No text'}
          </span>
          {email.attachments.length > 0 && <Paperclip size={14} aria-label="Has files" />}
          {when}
        </button>
      </article>
    );
  const heading = (
    <>
      {face}
      <span className={styles.who}>
        <span className={styles.name}>
          <span className={styles.nameText}>{sender.name}</span>
          {sender.name !== sender.address && (
            <span className={styles.address}>{sender.address}</span>
          )}
        </span>
        <span className={styles.to}>
          to {listNames(email.to, ours, 'us') || 'nobody'}
          {email.cc.length > 0 && `, cc ${listNames(email.cc, ours, 'us')}`}
          {email.bcc.length > 0 && `, bcc ${listNames(email.bcc, ours, 'us')}`}
        </span>
      </span>
    </>
  );
  return (
    <article
      aria-label={`Email from ${sender.name}`}
      data-direction={email.direction}
      className={styles.message}
    >
      <header className={styles.head}>
        {only ? (
          <div className={styles.heading}>{heading}</div>
        ) : (
          <button type="button" aria-expanded className={styles.heading} onClick={onToggle}>
            {heading}
          </button>
        )}
        {when}
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`Actions for the email from ${sender.name}`} size="sm">
              <Ellipsis aria-hidden="true" />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end">
            {onWrite && (
              <>
                <MenuItem icon={<Reply size={16} />} onSelect={() => onWrite('reply')}>
                  Reply
                </MenuItem>
                <MenuItem icon={<ReplyAll size={16} />} onSelect={() => onWrite('all')}>
                  Reply to all
                </MenuItem>
                <MenuItem icon={<Forward size={16} />} onSelect={() => onWrite('forward')}>
                  Forward
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<SquareArrowOutUpRight size={16} />}
              onSelect={() => router.push(`/${sent ? 'emails' : 'inbound'}/${email.id}`)}
            >
              {sent ? 'Open delivery details' : 'Open the received record'}
            </MenuItem>
          </MenuContent>
        </Menu>
      </header>
      <div className={styles.content}>
        <MailBody email={email} />
        {email.attachments.length > 0 && (
          <ul aria-label="Files" className={styles.files}>
            {email.attachments.map((file) => (
              <li key={file.id}>
                <FileButton email={email} file={file} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

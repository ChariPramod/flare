'use client';
import { Ellipsis, Forward, Paperclip, Reply, ReplyAll, SquareArrowOutUpRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { date } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { Banner } from '../ds/banner';
import { Button, IconButton } from '../ds/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { TextLink } from '../ds/text-link';
import { DeliveryPill } from '../sending-parts';
import type { Email } from './data';
import { FileButton } from './file-button';
import { MailBody } from './mail-body';
import styles from './message.module.css';
import { listNames, readPerson } from './people';
import type { Write } from './view';
import { deliveryOf, mailTime, splitQuote } from './words';

export const trouble = ({ last_event }: Email) =>
  last_event !== null && deliveryOf(last_event).tone !== 'quiet';

function DeliveryState({ event, href }: { event: string; href: string }) {
  const { tone, title, detail } = deliveryOf(event);
  if (tone === 'quiet')
    return (
      <TextLink variant="quiet" href={href} className={styles.delivery}>
        {title}
      </TextLink>
    );
  return (
    <Banner
      tone={tone}
      title={title}
      action={
        <Button size="sm" variant="outline" href={href}>
          See what happened
        </Button>
      }
    >
      {detail}
    </Banner>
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
  const record = sent ? email.email_id && `/emails/${email.email_id}` : `/inbound/${email.id}`;
  const files = sent
    ? `platform/emails/${email.email_id}/attachments`
    : `platform/emails/receiving/${email.id}/attachments`;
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
          {trouble(email) && <DeliveryPill status={email.last_event!} />}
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
  const delivery = email.last_event && record && (
    <DeliveryState event={email.last_event} href={record} />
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
                {record && <MenuSeparator />}
              </>
            )}
            {record && (
              <MenuItem
                icon={<SquareArrowOutUpRight size={16} />}
                onSelect={() => router.push(record)}
              >
                {sent ? 'Open delivery details' : 'Open the received record'}
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      </header>
      <div className={styles.content}>
        {trouble(email) && delivery}
        <MailBody email={email} />
        {email.attachments.length > 0 && (
          <ul aria-label="Files" className={styles.files}>
            {email.attachments.map((file) => (
              <li key={file.id}>
                <FileButton path={`${files}/${file.id}`} {...file} />
              </li>
            ))}
          </ul>
        )}
        {!trouble(email) && delivery}
      </div>
    </article>
  );
}

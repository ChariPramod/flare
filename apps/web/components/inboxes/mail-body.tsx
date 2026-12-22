'use client';
import { ChevronDown, ExternalLink, Image as ImageIcon, Link2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useApi } from '../../lib/api';
import { Button } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { Popover, PopoverContent, PopoverTrigger } from '../ds/popover';
import { SafeEmailPreview } from '../email-builder/safe-email-preview';
import type { Email } from './data';
import styles from './mail-body.module.css';
import { looksDesigned, readReceived, type ReceivedLink } from './received';
import { linkParts, plural, splitQuote } from './words';

export function MailText({ children }: { children: string }) {
  return linkParts(children).map((part, index) =>
    part.href ? (
      <a
        key={index}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className={styles.link}
      >
        {part.text}
      </a>
    ) : (
      part.text
    ),
  );
}

function Links({ links }: { links: ReceivedLink[] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" leading={<Link2 size={14} aria-hidden="true" />}>
          {plural(links.length, 'link')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        title="Links in this email"
        description="Check where a link really goes before you open it."
        className={styles.links}
      >
        <ul>
          {links.slice(0, 50).map(({ label, address }) => (
            <li key={address}>
              <span className={styles.linkWords}>
                <span className={styles.linkLabel}>{label || 'Picture'}</span>
                <span className={styles.linkAddress}>{address}</span>
              </span>
              <CopyButton value={address} label={`Copy ${label || 'the address'}`} size="xs" />
              {/^https?:/i.test(address) && (
                <a
                  href={address}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  aria-label={`Open ${label || address} in a new tab`}
                  className={styles.open}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function Formatted({ email }: { email: Email }) {
  const embedded = email.direction === 'inbound' && /\bcid:/i.test(email.html ?? '');
  return embedded ? (
    <WithPictures email={email} />
  ) : (
    <Frame source={email.html ?? ''} subject={email.subject} />
  );
}

function WithPictures({ email }: { email: Email }) {
  const query = useApi<{ html: string | null }>(`platform/emails/receiving/${email.id}`);
  return <Frame source={query.data?.html ?? email.html ?? ''} subject={email.subject} />;
}

function Frame({ source, subject }: { source: string; subject: string | null }) {
  const [images, setImages] = useState(false);
  const [tall, setTall] = useState(false);
  const mail = useMemo(() => readReceived(source), [source]);
  const guess = mail.height + (images ? mail.remoteHeight : 24 * mail.remoteImages);
  const height = Math.min(560, Math.max(120, guess));
  return (
    <div className={styles.formatted}>
      <div className={styles.frame} data-tall={tall || undefined}>
        <SafeEmailPreview
          html={mail.html}
          images={images}
          scheme="light"
          height={tall ? Math.max(guess * 2, 1200) : height}
          title={`Email: ${subject || 'no subject'}`}
        />
      </div>
      <div className={styles.tools}>
        {mail.remoteImages > 0 && !images && (
          <Button
            size="xs"
            variant="outline"
            leading={<ImageIcon size={14} aria-hidden="true" />}
            title="Loading them can tell the sender that you read the email."
            onClick={() => setImages(true)}
          >
            Show {plural(mail.remoteImages, 'image')}
          </Button>
        )}
        {mail.links.length > 0 && <Links links={mail.links} />}
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={tall}
          leading={<ChevronDown size={14} aria-hidden="true" className={styles.arrow} />}
          onClick={() => setTall(!tall)}
        >
          {tall ? 'Show less' : 'Show it taller'}
        </Button>
        {mail.shortened && <span className={styles.note}>Only the first part is shown.</span>}
      </div>
    </div>
  );
}

export function MailBody({ email }: { email: Email }) {
  const { own, rest } = useMemo(
    () => splitQuote(email.text, email.reply_text),
    [email.text, email.reply_text],
  );
  const designed = Boolean(email.html && looksDesigned(email.html));
  const [formatted, setFormatted] = useState(designed || (!own && Boolean(email.html)));
  const [quoted, setQuoted] = useState(false);
  return (
    <div className={styles.body}>
      {formatted ? (
        <Formatted email={email} />
      ) : own ? (
        <div className={styles.text}>
          <MailText>{own}</MailText>
        </div>
      ) : (
        <p className={styles.note}>This email has no text.</p>
      )}
      {!formatted && quoted && rest && (
        <div className={styles.quote}>
          <MailText>{rest}</MailText>
        </div>
      )}
      <div className={styles.tools}>
        {!formatted && rest && (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={quoted}
            onClick={() => setQuoted(!quoted)}
          >
            {quoted ? 'Hide quoted text' : 'Show quoted text'}
          </Button>
        )}
        {email.html && own && (
          <Button size="xs" variant="ghost" onClick={() => setFormatted(!formatted)}>
            {formatted ? 'Show as plain text' : 'Show the original design'}
          </Button>
        )}
      </div>
    </div>
  );
}

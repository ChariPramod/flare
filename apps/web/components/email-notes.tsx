'use client';
import type { ReactNode } from 'react';
import { date } from '../lib/api';
import { statusStory } from '../lib/email-status';
import { holdReason } from '../lib/hold-reasons';
import { Banner } from './ds/banner';
import { TextLink } from './ds/text-link';
import type { Email } from './email-model';
import styles from './sending.module.css';

function Note({
  label,
  tone,
  title,
  children,
}: {
  label: string;
  tone: 'blue' | 'sage' | 'amber';
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} data-tour="emails-status">
      <Banner tone={tone} title={title}>
        <div className={styles.noteWords}>{children}</div>
      </Banner>
    </section>
  );
}

function HoldNote({ email }: { email: Email }) {
  const reason = email.hold_reason ? holdReason(email.hold_reason) : undefined;
  return (
    <Note
      label="Email on hold"
      tone="amber"
      title={reason ? `On hold: ${reason.short.toLowerCase()}` : 'Sending is on hold'}
    >
      <p>
        {reason
          ? `${reason.meaning} ${reason.next}`
          : 'Something stops this email from leaving. Ask your platform operator what is needed.'}
      </p>
      {email.next_attempt_at && (
        <p>Flare checks again: {date(email.next_attempt_at)}. The email leaves then if it can.</p>
      )}
      {reason?.href && (
        <p>
          <TextLink href={reason.href} arrow>
            {reason.link}
          </TextLink>
        </p>
      )}
    </Note>
  );
}

function UncertainNote({ email }: { email: Email }) {
  const failed = email.recipients.filter(({ status }) => status === 'failed').length;
  return (
    <Note
      label="Uncertain email acceptance"
      tone="amber"
      title={
        failed
          ? 'This email may have arrived, nobody can tell'
          : 'An earlier try ended without an answer'
      }
    >
      <p>
        The connection to the mail server broke before it answered, so the server may have the
        email. Flare does not send it again on its own, because the recipient could then get it
        twice.
      </p>
      <p>
        {failed
          ? 'Ask the recipient, or your platform operator, whether it arrived before you send it again.'
          : 'The recipients below show what is known now.'}
      </p>
    </Note>
  );
}

const tones: Record<string, 'sage' | 'amber'> = { delivered: 'sage', delivery_delayed: 'amber' };

export function StatusNotes({ email, uncertain }: { email: Email; uncertain: boolean }) {
  const story = statusStory(email);
  return (
    <>
      {uncertain && <UncertainNote email={email} />}
      {story && (
        <Note
          label="Email delivery status"
          tone={tones[email.status] ?? 'blue'}
          title={story.title}
        >
          <p>{story.text}</p>
          {story.next && <p>Next try: {date(story.next)}.</p>}
        </Note>
      )}
      {email.status === 'held' && <HoldNote email={email} />}
    </>
  );
}

'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, PenLine, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, useApi, type Session } from '../../lib/api';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { toast } from '../ds/toast';
import { ProblemBanner, Waiting } from '../sending-parts';
import styles from './approval.module.css';
import { draftPath, type Draft, type DraftSummary } from './data';
import { MailText } from './mail-body';
import { draftTitle, listNames } from './people';
import { draftNodes } from './composer';
import { FileButton } from './file-button';
import { mailTime, richToText } from './words';

export function PendingDraft({
  inbox,
  summary,
  ours,
  writable,
  reveal,
  onEdit,
  onSent,
}: {
  inbox: string;
  summary: DraftSummary;
  ours: (string | null)[];
  writable: boolean;
  reveal: boolean;
  onEdit: () => void;
  onSent: () => void;
}) {
  const client = useQueryClient();
  const path = draftPath(inbox, summary.id);
  const agent = summary.author === 'agent';
  const draft = useApi<Draft>(path, 10000);
  const me = useApi<Session>('session').data?.user.id;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [asking, setAsking] = useState(false);
  const busy = useRef(false);
  const submission = useRef<{ version: string; key: string }>(undefined);
  const data = draft.data;
  const card = useRef<HTMLElement>(null);
  const shown = reveal && Boolean(data);
  useEffect(() => {
    if (shown) card.current?.scrollIntoView({ block: 'nearest' });
  }, [shown]);
  const text = data ? data.text?.trim() || richToText(draftNodes(data)) : '';
  const send = async () => {
    if (!data || busy.current) return;
    busy.current = true;
    if (submission.current?.version !== data.updated_at)
      submission.current = { version: data.updated_at, key: crypto.randomUUID() };
    setSending(true);
    setError(undefined);
    try {
      await api(`${path}/send`, 'POST', {}, submission.current.key);
      await client.invalidateQueries({ queryKey: ['api'] });
      onSent();
    } catch (reason) {
      setError(reason);
      busy.current = false;
      setSending(false);
    }
  };
  const discard = async () => {
    await api(path, 'DELETE');
    void client.invalidateQueries({ queryKey: ['api'] });
    toast.success('Draft discarded');
  };
  return (
    <section
      ref={card}
      aria-label={agent ? 'Answer waiting for approval' : 'Draft'}
      data-kind={summary.needs_approval ? 'approval' : 'draft'}
      className={styles.card}
    >
      <header className={styles.head}>
        <span className={styles.icon} aria-hidden="true">
          {agent ? <Bot size={16} /> : <PenLine size={16} />}
        </span>
        <div className={styles.words}>
          <h3 className={styles.title}>{draftTitle(summary, me)}</h3>
          <p className={styles.detail}>
            {summary.needs_approval && 'Nothing is sent until you send it. '}
            To {listNames(summary.to, ours, 'us') || 'nobody yet'}
            {summary.cc.length > 0 && `, cc ${listNames(summary.cc, ours, 'us')}`}
            {summary.created_by?.type === 'api_key' &&
              `. Handed in with the API key “${summary.created_by.name}”.`}
          </p>
        </div>
        <time dateTime={summary.updated_at} className={styles.time}>
          {mailTime(summary.updated_at)}
        </time>
      </header>
      {data ? (
        <div className={styles.text}>
          {text ? <MailText>{text}</MailText> : 'Nothing is written yet.'}
        </div>
      ) : draft.error ? (
        <ProblemBanner
          title="The draft could not be loaded"
          error={draft.error}
          busy={draft.isFetching}
          onRetry={() => void draft.refetch()}
        />
      ) : (
        <Waiting>Loading the draft…</Waiting>
      )}
      {summary.attachments.length > 0 && (
        <ul aria-label="Files" className={styles.files}>
          {summary.attachments.map((file) => (
            <li key={file.id}>
              <FileButton path={`${path}/attachments/${file.id}`} {...file} />
            </li>
          ))}
        </ul>
      )}
      <ProblemBanner title="It was not sent" error={error} />
      {writable && (
        <div className={styles.actions}>
          {summary.needs_approval && (
            <Button
              size="sm"
              variant="primary"
              loading={sending}
              disabled={!text || !summary.to.length}
              leading={<Send size={16} aria-hidden="true" />}
              onClick={() => void send()}
            >
              Send answer
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={sending}
            leading={<PenLine size={16} aria-hidden="true" />}
            onClick={onEdit}
          >
            {summary.needs_approval ? 'Edit' : 'Continue writing'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={sending}
            leading={<Trash2 size={16} aria-hidden="true" />}
            onClick={() => setAsking(true)}
          >
            Discard
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Discard this draft?"
        description="The text and its files are deleted. The conversation stays."
        confirmLabel="Discard"
        cancelLabel="Keep it"
        onConfirm={discard}
      />
    </section>
  );
}

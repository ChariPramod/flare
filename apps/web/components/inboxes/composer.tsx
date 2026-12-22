'use client';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bold,
  ChevronLeft,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, isMissing, useApi, type Session } from '../../lib/api';
import { Button, IconButton } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { formatBytes } from '../ds/files';
import { Kbd } from '../ds/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '../ds/popover';
import { SaveStatus, useAutoSave } from '../ds/save-status';
import { Segment, Segmented } from '../ds/segmented';
import { TagInput } from '../ds/tag-input';
import { emailProblem } from '../ds/tags';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import { Tooltip } from '../ds/tooltip';
import { UploadList } from '../ds/upload-list';
import type { RichNode } from '../email-builder/design';
import { safeLink } from '../email-builder/render';
import { domToRich } from '../email-builder/rich-dom';
import RichText, { type TextTools } from '../email-builder/rich-text';
import { ProblemBanner, Waiting } from '../sending-parts';
import styles from './composer.module.css';
import {
  draftPath,
  inboxPath,
  threadPath,
  type Draft,
  type DraftSummary,
  type Email,
  type DraftAuthor,
  type Inbox,
  type StoredFile,
} from './data';
import {
  draftStore,
  savedForward,
  saveForward,
  type DraftFile,
  type Upload,
  type Writing,
} from './draft-store';
import { downloadFile } from './file-button';
import { answerTo, listNames, named, otherWriter, readPerson } from './people';
import type { Write } from './view';
import { isBlank, richToMail, richToText, textToRich } from './words';

type Answer = { thread: string; email: Email };
export type ComposerProps = {
  inbox: Inbox;
  write: Write;
  answer?: Answer;
  stored?: DraftSummary;
  draft?: string;
  onWrite: (write: Write) => void;
  onDraft: (id: string) => void;
  onClose: () => void;
  onSent: (to: string[]) => void;
};
type Start = {
  id: string;
  writing: Writing;
  files: DraftFile[];
  byAgent: boolean;
  writer: DraftAuthor;
};

const nothing: Writing = { to: [], cc: [], bcc: [], subject: '', nodes: [] };
const addresses = (values: string[]) => values.map((value) => readPerson(value).address);
const squeeze = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();

export function draftNodes(draft: { html: string | null; text: string | null }): RichNode[] {
  if (!draft.html) return textToRich(draft.text ?? '');
  return domToRich(new DOMParser().parseFromString(draft.html, 'text/html').body);
}

function fromDraft(draft: Draft): Writing {
  return {
    to: addresses(draft.to),
    cc: addresses(draft.cc),
    bcc: addresses(draft.bcc),
    subject: draft.subject ?? '',
    nodes: draftNodes(draft),
  };
}
const storedFile = ({ id, filename, size }: StoredFile): DraftFile => ({
  id,
  name: filename,
  size,
});

export function Composer(props: ComposerProps) {
  const { inbox, write, answer, stored, draft } = props;
  const [start, setStart] = useState<Start>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const [place] = useState(() =>
    answer ? `${answer.email.id}${write === 'forward' ? ':forward' : ''}` : draft || 'new',
  );
  const known = stored?.id ?? draft ?? '';
  const ready = start !== undefined;
  useEffect(() => {
    if (ready) return;
    let stopped = false;
    const ours = [inbox.email_address, inbox.receiving_address];
    const load = async (): Promise<Start> => {
      await draftStore.settle(place);
      const kept = draftStore.read(place);
      const blank = { id: '', files: [], byAgent: false, writer: null };
      if (write === 'forward')
        return {
          ...blank,
          writing: kept?.writing ?? { ...nothing, ...savedForward(place) },
          files: draftStore.forwardFiles(place),
        };
      const id = kept ? kept.id : known;
      if (id) {
        const found = await api<Draft>(draftPath(inbox.id, id)).catch((problem) => {
          if (kept) return undefined;
          throw problem;
        });
        if (found)
          return {
            id,
            byAgent: found.author === 'agent',
            writer: found.created_by,
            files: found.attachments.map(storedFile),
            writing: kept?.writing ?? fromDraft(found),
          };
      }
      if (kept) return { ...blank, ...kept };
      if (!answer) return { ...blank, writing: nothing };
      const { to, others } = answerTo(answer.email, ours);
      return { ...blank, writing: { ...nothing, to, cc: write === 'all' ? others : [] } };
    };
    load().then(
      (value) => !stopped && setStart(value),
      (problem) => !stopped && setError(problem),
    );
    return () => {
      stopped = true;
    };
  }, [ready, place, known, write, answer, inbox, attempt]);
  if (error)
    return (
      <div className={styles.composer}>
        <ProblemBanner
          title="The draft could not be loaded"
          error={error}
          onRetry={() => {
            setError(undefined);
            setAttempt(attempt + 1);
          }}
        />
      </div>
    );
  if (!start)
    return (
      <div className={styles.composer}>
        <Waiting>Opening your draft…</Waiting>
      </div>
    );
  return <Editor {...props} start={start} place={place} />;
}

const readContent = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });

const readUpload = async (file: File): Promise<Upload> => ({
  filename: file.name,
  content: await readContent(file),
  ...(file.type && { content_type: file.type }),
});

function Tool({
  label,
  shortcut,
  onPress,
  children,
}: {
  label: string;
  shortcut?: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label} shortcut={shortcut}>
      <IconButton
        label={label}
        size="sm"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onPress}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}

function LinkTool({ tools }: { tools: React.RefObject<TextTools | null> }) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [problem, setProblem] = useState('');
  const change = (next: boolean) => {
    if (next) setAddress(tools.current?.currentLink().address ?? '');
    setProblem('');
    setOpen(next);
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <IconButton label="Add a link" size="sm">
          <Link2 size={16} aria-hidden="true" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent title="Link" onCloseAutoFocus={(event) => event.preventDefault()}>
        <form
          noValidate
          className={styles.linkForm}
          onSubmit={(event) => {
            event.preventDefault();
            const typed = address.trim();
            const full = typed && !/^[a-z]+:|@/i.test(typed) ? `https://${typed}` : typed;
            if (full && !safeLink(full)) return setProblem('Enter a web or email address.');
            setOpen(false);
            tools.current?.setLink(full);
          }}
        >
          <Field label="Address" error={problem}>
            <Input
              autoFocus
              autoComplete="off"
              inputMode="url"
              placeholder="https://"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </Field>
          <Button type="submit" size="sm" variant="primary">
            {address.trim() ? 'Set link' : 'Remove link'}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function Editor({
  inbox,
  write,
  answer,
  start,
  place,
  onWrite,
  onDraft,
  onClose,
  onSent,
}: ComposerProps & { start: Start; place: string }) {
  const client = useQueryClient();
  const forward = write === 'forward';
  const standalone = write === 'new';
  const [writing, setWriting] = useState(start.writing);
  const [files, setFiles] = useState(start.files);
  const [expanded, setExpanded] = useState(standalone || forward);
  const [copies, setCopies] = useState(start.writing.cc.length > 0 || start.writing.bcc.length > 0);
  const [error, setError] = useState<{ title: string; reason: unknown }>();
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState(false);
  const latest = useRef(start.writing);
  const held = useRef(start.files);
  const id = useRef(start.id);
  const finished = useRef(false);
  const busy = useRef(false);
  const mounted = useRef(false);
  const dirty = useRef(Boolean(draftStore.read(place)));
  const submission = useRef<{ body: string; key: string }>(undefined);
  const tools = useRef<TextTools>(null);
  const picker = useRef<HTMLInputElement>(null);
  const limits = useApi<{ attachment_max_bytes?: number }>('email-capabilities').data;
  const ours = [inbox.email_address, inbox.receiving_address];
  const session = useApi<Session>('session').data;
  const writer = otherWriter(start.writer, session?.user.id);
  const others = answer ? answerTo(answer.email, ours).others : [];

  const known = answer
    ? [answer.email.from, ...answer.email.to, ...answer.email.cc, ...answer.email.reply_to]
    : [];

  const bodyOf = (value: Writing) => {
    const blank = isBlank(value.nodes);
    const good = (list: string[]) =>
      list.filter((address) => !emailProblem(address)).map((address) => named(address, known));
    return {
      to: good(value.to),
      cc: good(value.cc),
      bcc: good(value.bcc),
      subject: value.subject.trim() || null,
      html: blank ? null : richToMail(value.nodes),
      text: blank ? null : richToText(value.nodes),
    };
  };
  const showFiles = (update: (files: DraftFile[]) => DraftFile[]) => {
    held.current = update(held.current);
    setFiles(held.current);
    if (forward) draftStore.keepForwardFiles(place, held.current);
  };

  const create = async (value: Writing, first?: Upload) => {
    const body = bodyOf(value);
    const created = await api<{ id: string }>(`${inboxPath(inbox.id)}/drafts`, 'POST', {
      ...(answer && { thread_id: answer.thread, reply_to_email_id: answer.email.id }),
      ...body,
      ...(first && { attachments: [first] }),
    });
    if (answer) {
      const found = await api<Draft>(draftPath(inbox.id, created.id));
      if (squeeze(found.text) !== squeeze(body.text))
        throw new Error(
          'Somebody started another answer to this email. Copy your text, then close and open the answer again to see theirs.',
        );
    }
    id.current = created.id;
    const kept = draftStore.read(place);
    if (kept) draftStore.keep(place, { ...kept, id: created.id });
    if (standalone && mounted.current) onDraft(created.id);
  };
  const store = async (value: Writing) => {
    if (finished.current || !dirty.current) return;
    if (forward) {
      saveForward(place, value);
      dirty.current = false;
      return;
    }
    const body = bodyOf(value);
    const empty =
      !body.html && !body.subject && !held.current.length && (!standalone || !body.to.length);
    if (empty && (!id.current || standalone)) return;
    if (id.current) await api(draftPath(inbox.id, id.current), 'PATCH', body);
    else {
      await create(value);
      void client.invalidateQueries({ queryKey: ['api'] });
    }
    if (latest.current === value) {
      dirty.current = false;
      draftStore.drop(place);
    }
  };
  const save = (value: Writing) =>
    draftStore
      .queue(place, () => store(value))
      .then(
        () => setError(undefined),
        (reason) => {
          if (!finished.current) setError({ title: 'Your text is not saved yet', reason });
          throw reason;
        },
      );
  const auto = useAutoSave(save, 700);

  const change = (patch: Partial<Writing>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    dirty.current = true;
    setWriting(next);
    draftStore.keep(place, { id: id.current, writing: next });
    auto.change(next);
    return true;
  };

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (finished.current || forward) return;
      if (dirty.current || held.current.some((file) => file.adding)) event.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [forward]);
  useEffect(() => {
    if (!standalone && !forward) tools.current?.focus();
  }, [standalone, forward]);
  const { change: autoSave } = auto;
  useEffect(() => {
    mounted.current = true;
    if (dirty.current) autoSave(latest.current);
    return () => {
      mounted.current = false;
    };
  }, [autoSave]);

  const recipients = [...writing.to, ...writing.cc, ...writing.bcc];
  const wrong = recipients.find((address) => emailProblem(address));
  const blocker = !recipients.length
    ? 'Add who gets it.'
    : wrong
      ? `Check the address ${wrong}.`
      : !forward && isBlank(writing.nodes)
        ? 'Write something first.'
        : files.some((file) => file.adding)
          ? 'Files are still being added.'
          : '';

  const send = async () => {
    if (busy.current || blocker) return;
    busy.current = true;
    setSending(true);
    setError(undefined);
    try {
      const value = latest.current;
      const content = JSON.stringify([
        value.to,
        value.cc,
        value.bcc,
        value.subject,
        value.nodes,
        held.current.map((file) => file.id),
      ]);
      if (submission.current?.body !== content)
        submission.current = { body: content, key: crypto.randomUUID() };
      const { key } = submission.current;
      if (forward && answer) {
        const { subject, html, text, ...people } = bodyOf(value);
        await api(
          `${threadPath(inbox.id, answer.thread)}/emails/${answer.email.id}/forward`,
          'POST',
          {
            ...people,
            ...(subject && { subject }),
            ...(html && { html, text }),
            ...(held.current.length && {
              attachments: held.current.map(({ upload }) => upload),
            }),
          },
          key,
        );
        saveForward(place);
      } else {
        await draftStore.queue(place, () => store(value));
        await api(`${draftPath(inbox.id, id.current)}/send`, 'POST', {}, key);
      }
      finished.current = true;
      draftStore.forget(place);
      await client.invalidateQueries({ queryKey: ['api'] });
      onSent(value.to);
    } catch (reason) {
      setError({ title: 'It was not sent', reason });
      busy.current = false;
      setSending(false);
    }
  };

  const discard = async () => {
    finished.current = true;
    try {
      await draftStore.settle(place);
      if (forward) saveForward(place);
      else if (id.current) await api(draftPath(inbox.id, id.current), 'DELETE');
    } catch (reason) {
      finished.current = false;
      throw reason;
    }
    draftStore.forget(place);
    void client.invalidateQueries({ queryKey: ['api'] });
    toast.success(forward ? 'Text discarded' : 'Draft discarded');
    onClose();
  };
  const untouched = isBlank(writing.nodes) && !files.length && !id.current;

  const upload = async (file: File, row: string) => {
    const input = await readUpload(file);
    const gone = () => finished.current || !held.current.some((item) => item.id === row);
    if (gone()) return;
    let stored: StoredFile | undefined;
    if (standalone && !id.current) {
      await create(latest.current, input);
      stored = (await api<Draft>(draftPath(inbox.id, id.current))).attachments[0];
    } else {
      if (!id.current) await create(latest.current);
      stored = await api<StoredFile>(
        `${draftPath(inbox.id, id.current)}/attachments`,
        'POST',
        input,
      );
    }
    if (stored && gone() && !finished.current)
      await api(`${draftPath(inbox.id, id.current)}/attachments/${stored.id}`, 'DELETE');
    else
      showFiles((list) =>
        list.flatMap((item) => (item.id !== row ? [item] : stored ? [storedFile(stored)] : [])),
      );
    void client.invalidateQueries({ queryKey: ['api'] });
  };
  const addFiles = async (chosen: File[]) => {
    if (!chosen.length) return;
    const total = [...held.current, ...chosen].reduce((sum, file) => sum + file.size, 0);
    const max = limits?.attachment_max_bytes;
    if (max && total > max)
      return setError({
        title: 'Too much to attach',
        reason: new Error(
          `Together the files are ${formatBytes(total)}. The limit is ${formatBytes(max)}.`,
        ),
      });
    setError(undefined);
    const rows = chosen.map((file) => ({
      file,
      row: { id: crypto.randomUUID(), name: file.name, size: file.size, adding: true },
    }));
    showFiles((list) => [...list, ...rows.map(({ row }) => row)]);
    for (const { file, row } of rows)
      try {
        if (forward) {
          const ready = { ...row, adding: false, upload: await readUpload(file) };
          showFiles((list) => list.map((item) => (item.id === row.id ? ready : item)));
        } else await draftStore.queue(place, () => upload(file, row.id));
      } catch (reason) {
        showFiles((list) => list.filter((item) => item.id !== row.id));
        setError({ title: `${file.name} was not added`, reason });
      }
  };
  const removeFile = async (file: string) => {
    const found = held.current.find((item) => item.id === file);
    showFiles((list) => list.filter((item) => item.id !== file));
    if (!found || forward || found.adding) return;
    try {
      await draftStore.queue(place, () =>
        api(`${draftPath(inbox.id, id.current)}/attachments/${file}`, 'DELETE'),
      );
      void client.invalidateQueries({ queryKey: ['api'] });
    } catch (reason) {
      if (isMissing(reason)) return;
      showFiles((list) => [...list, found]);
      setError({ title: `${found.name} was not removed`, reason });
    }
  };
  const everyone = others.every((address) => writing.cc.includes(address));
  const mode = everyone ? 'all' : 'reply';
  const chooseMode = (next: string) => {
    if (next === mode) return;
    change({
      cc:
        next === 'all'
          ? [...writing.cc, ...others.filter((address) => !writing.cc.includes(address))]
          : writing.cc.filter((address) => !others.includes(address)),
    });
    onWrite(next as Write);
  };

  const title = standalone ? 'New message' : forward ? 'Forward' : 'Answer';
  const people = (
    <>
      <div className={styles.line}>
        <span id={`${place}-to`}>To</span>
        <TagInput
          label="To"
          placeholder="name@company.com"
          values={writing.to}
          onValuesChange={(to) => change({ to })}
        />
        {!copies && (
          <Button size="xs" variant="ghost" onClick={() => setCopies(true)}>
            Cc and bcc
          </Button>
        )}
      </div>
      {copies && (
        <>
          <div className={styles.line}>
            <span>Cc</span>
            <TagInput
              label="Cc"
              placeholder="Everyone sees these people"
              values={writing.cc}
              onValuesChange={(cc) => change({ cc })}
            />
          </div>
          <div className={styles.line}>
            <span>Bcc</span>
            <TagInput
              label="Bcc"
              placeholder="Nobody sees these people"
              values={writing.bcc}
              onValuesChange={(bcc) => change({ bcc })}
            />
          </div>
        </>
      )}
      {standalone && (
        <div className={styles.line}>
          <span>Subject</span>
          <Input
            aria-label="Subject"
            value={writing.subject}
            maxLength={998}
            onChange={(event) => change({ subject: event.target.value })}
          />
        </div>
      )}
    </>
  );

  return (
    <section
      aria-label={title}
      data-kind={standalone ? 'page' : 'answer'}
      className={styles.composer}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void send();
        } else if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className={styles.head}>
        <Button
          size="sm"
          variant="ghost"
          className={styles.back}
          leading={<ChevronLeft size={16} aria-hidden="true" />}
          onClick={onClose}
        >
          {standalone ? 'Back' : 'Conversation'}
        </Button>
        {!standalone && !forward && others.length > 0 ? (
          <Segmented size="sm" label="Who gets the answer" value={mode} onValueChange={chooseMode}>
            <Segment value="reply">Reply</Segment>
            <Segment value="all">Reply to all</Segment>
          </Segmented>
        ) : (
          <h2 className={styles.title}>{title}</h2>
        )}
        <span className={styles.space} />
        {forward ? (
          <span className={styles.quiet}>Kept on this device</span>
        ) : (
          <SaveStatus state={auto.state} time={auto.time} onRetry={() => void auto.retry()} />
        )}
        <Tooltip label="Close, the draft stays" shortcut="Esc">
          <IconButton label="Close" size="sm" className={styles.close} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </Tooltip>
      </header>
      {start.byAgent && (
        <p className={styles.agent}>
          Your assistant wrote this. Change what you like before it goes out.
        </p>
      )}
      {!start.byAgent && writer && (
        <p className={styles.agent}>{writer} started this draft. You are changing the same one.</p>
      )}
      {expanded ? (
        <div className={styles.people}>{people}</div>
      ) : (
        <button type="button" className={styles.summary} onClick={() => setExpanded(true)}>
          <span>
            To <b>{listNames(writing.to, ours, 'us') || 'nobody yet'}</b>
            {writing.cc.length > 0 && (
              <>
                , cc <b>{listNames(writing.cc, ours, 'us')}</b>
              </>
            )}
          </span>
          <span className={styles.edit}>Change</span>
        </button>
      )}
      <div className={styles.paper}>
        <RichText
          rich
          value={writing.nodes}
          label="Message"
          placeholder={forward ? 'Add a note, if you like' : 'Write your message'}
          style={{}}
          className={styles.text}
          tools={tools}
          disabled={sending}
          active
          onChange={(nodes) => change({ nodes })}
          onLimit={(reason) => toast.info('That is too long', { description: reason })}
        />
        {forward && (
          <p className={styles.quiet}>
            The original email and its files are added below your note.
          </p>
        )}
        {files.length > 0 && (
          <UploadList
            label="Files"
            items={files.map(({ id: file, name, size, adding }) => ({
              id: file,
              name,
              size,
              state: adding ? 'uploading' : 'done',
              title:
                adding || forward ? undefined : (
                  <button
                    type="button"
                    aria-label={`Download ${name}`}
                    className={styles.fileName}
                    onClick={() =>
                      void downloadFile(
                        `${draftPath(inbox.id, id.current)}/attachments/${file}`,
                        name,
                      )
                    }
                  >
                    {name}
                  </button>
                ),
            }))}
            onRemove={(file) => void removeFile(file)}
          />
        )}
        <ProblemBanner title={error?.title} error={error?.reason} />
      </div>
      <footer className={styles.foot}>
        <Button
          variant="primary"
          size="sm"
          loading={sending}
          disabled={Boolean(blocker)}
          title={blocker || undefined}
          leading={<Send size={16} aria-hidden="true" />}
          trailing={
            <Kbd variant="plain" className={styles.key}>
              ⌘↵
            </Kbd>
          }
          aria-keyshortcuts="Meta+Enter Control+Enter"
          onClick={() => void send()}
        >
          Send
        </Button>
        <div role="group" aria-label="Text style" className={styles.tools}>
          <Tool label="Bold" shortcut="⌘B" onPress={() => tools.current?.format('bold')}>
            <Bold size={16} aria-hidden="true" />
          </Tool>
          <Tool label="Italic" shortcut="⌘I" onPress={() => tools.current?.format('italic')}>
            <Italic size={16} aria-hidden="true" />
          </Tool>
          <Tool label="Bullets" onPress={() => tools.current?.format('insertUnorderedList')}>
            <List size={16} aria-hidden="true" />
          </Tool>
          <Tool label="Numbers" onPress={() => tools.current?.format('insertOrderedList')}>
            <ListOrdered size={16} aria-hidden="true" />
          </Tool>
          <LinkTool tools={tools} />
          <Tool label="Add files" onPress={() => picker.current?.click()}>
            <Paperclip size={16} aria-hidden="true" />
          </Tool>
        </div>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Files to add"
          onChange={(event) => {
            void addFiles([...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
        <span className={styles.space} />
        <Tooltip label={forward ? 'Discard this text' : 'Discard the draft'}>
          <IconButton
            label={forward ? 'Discard this text' : 'Discard the draft'}
            size="sm"
            onClick={() => (untouched ? onClose() : setAsking(true))}
          >
            <Trash2 size={16} aria-hidden="true" />
          </IconButton>
        </Tooltip>
      </footer>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Discard what you wrote?"
        description="The text and its files are deleted. This cannot be undone."
        confirmLabel="Discard"
        cancelLabel="Keep it"
        onConfirm={discard}
      />
    </section>
  );
}

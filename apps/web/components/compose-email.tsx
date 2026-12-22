'use client';
import { ListChecks, Paperclip, Send } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { api, useAction, useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { FieldRow } from './ds/form-layout';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { UploadList } from './ds/upload-list';
import { EmailCheck, type CheckResult } from './email-check';
import { ProblemBanner, Quiet } from './sending-parts';
import styles from './sending.module.css';

export type EmailRequest = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string[];
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  tags?: unknown[];
  attachments: { filename?: string; content_type?: string; size?: number }[];
};
export type EmailDraft = { request: EmailRequest; trafficClass?: string | null };
type EmailCapabilities = {
  attachment_max_bytes: number;
  attachment_max_count: number;
  mime_max_bytes: number;
};

function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`;
  if (bytes >= 1024)
    return `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KiB`;
  return `${bytes.toLocaleString()} bytes`;
}

const listOf = (value: unknown) =>
  String(value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function addressProblem(value: unknown, required: string) {
  const list = listOf(value);
  if (!list.length) return required;
  for (const item of list) {
    const problem = emailProblem(item.match(/<([^<>]+)>$/)?.[1] ?? item);
    if (problem) return `${item}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`;
  }
  return '';
}

function findProblems(form: Record<string, unknown>) {
  return {
    from: addressProblem(form.from, 'Enter the sender address.'),
    to: addressProblem(form.to, 'Enter at least one recipient.'),
    cc: addressProblem(form.cc, ''),
    bcc: addressProblem(form.bcc, ''),
    subject: String(form.subject ?? '').trim() ? '' : 'Enter a subject.',
    body: String(form.body ?? '').trim() ? '' : 'Write the message.',
  };
}
type Problems = Partial<ReturnType<typeof findProblems>>;

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () =>
      reject(new Error(`Could not read ${file.name}. Try selecting the file again.`));
    reader.onabort = () =>
      reject(new Error(`Reading ${file.name} was interrupted. Your message is still here.`));
    reader.readAsDataURL(file);
  });
}

function copiedNote({ request }: EmailDraft) {
  return [
    'Check the recipients before you send. This creates a new email.',
    request.html && request.text && 'Only the HTML part is copied, not the plain-text part.',
    (Object.keys(request.headers ?? {}).length > 0 || Boolean(request.tags?.length)) &&
      'Custom headers and tags are not copied.',
    request.attachments.length > 0 && 'Attachments are not copied, so add them again.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function Compose({
  open,
  onOpenChange,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft?: EmailDraft;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent size="wide" onInteractOutside={(event) => event.preventDefault()}>
        <ComposeForm draft={draft} pending={pending} onPending={setPending} />
      </DialogContent>
    </Dialog>
  );
}

function ComposeForm({
  draft,
  pending,
  onPending,
}: {
  draft?: EmailDraft;
  pending: boolean;
  onPending: (pending: boolean) => void;
}) {
  const domains = useApi<{ id: string; name: string; status: string }[]>('domains');
  const capabilities = useApi<EmailCapabilities>('email-capabilities');
  const send = useAction<{ id: string }>('emails', 'POST', true, {
    successMessage: 'Email accepted for processing',
  });
  const check = useMutation({
    meta: { successMessage: false },
    mutationFn: (email: unknown) => api<CheckResult>('platform/emails/check', 'POST', email),
  });
  const router = useRouter();
  const root = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const nextFile = useRef(0);
  const [format, setFormat] = useState(draft?.request.html ? 'html' : 'text');
  const [traffic, setTraffic] = useState(draft?.trafficClass ?? 'default');
  const [files, setFiles] = useState<{ id: string; file: File }[]>([]);
  const [problems, setProblems] = useState<Problems>({});
  const [error, setError] = useState<unknown>();

  const html = format === 'html';
  const verified = domains.data?.filter(({ status }) => status === 'verified') ?? [];
  const totalBytes = files.reduce((sum, { file }) => sum + file.size, 0);
  const limits = capabilities.error ? undefined : capabilities.data;
  const limitsMissing = files.length > 0 && !limits;
  const maxBytes = limits?.attachment_max_bytes;
  const maxCount = limits?.attachment_max_count ?? 50;
  const attachmentProblem =
    files.length > maxCount
      ? `Select at most ${maxCount} attachments. Remove files before sending.`
      : maxBytes !== undefined && totalBytes > maxBytes
        ? `Combined attachments exceed the ${fileSize(maxBytes)} limit. Remove files before sending.`
        : null;
  const blocked = Boolean(attachmentProblem) || limitsMissing;

  const read = async () => {
    const element = root.current!;
    const form = Object.fromEntries(new FormData(element));
    const found = findProblems(form);
    setProblems(found);
    const first = Object.entries(found).find(([, problem]) => problem)?.[0];
    if (first) {
      element.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const attachments = await Promise.all(
      files.map(async ({ file }) => ({
        filename: file.name,
        content_type: file.type || 'application/octet-stream',
        content: await readFile(file),
      })),
    );
    const cc = listOf(form.cc);
    const bcc = listOf(form.bcc);
    return {
      from: form.from,
      subject: form.subject,
      to: listOf(form.to),
      ...(cc.length && { cc }),
      ...(bcc.length && { bcc }),
      ...(draft?.request.reply_to?.length && { reply_to: draft.request.reply_to }),
      [html ? 'html' : 'text']: form.body,
      ...(form.scheduled_at && { scheduled_at: form.scheduled_at }),
      ...(traffic !== 'default' && { traffic_class: traffic }),
      attachments,
    };
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || blocked) return;
    setError(undefined);
    send.reset();
    onPending(true);
    try {
      const email = await read();
      if (email) router.push(`/emails/${(await send.mutateAsync(email)).id}`);
    } catch (problem) {
      setError(problem);
    } finally {
      onPending(false);
    }
  };
  const runCheck = async () => {
    setError(undefined);
    try {
      const email = await read();
      if (!email) return;
      check.mutate(email);
    } catch (problem) {
      setError(problem);
    }
  };
  const outdated = () => {
    if (check.data || check.error) check.reset();
  };
  const fixed = (name: keyof Problems) => () => {
    if (problems[name]) setProblems({ ...problems, [name]: '' });
  };

  return (
    <form
      ref={root}
      noValidate
      className={styles.dialogForm}
      aria-busy={pending}
      onChange={outdated}
      onSubmit={submit}
    >
      <DialogHeader
        title={draft ? 'Send this email again' : 'Send an email'}
        description="Send now or schedule for later. Your sender domain must be verified."
        closeDisabled={pending}
      />
      <DialogBody>
        <fieldset disabled={pending} className={styles.fields}>
          {draft && (
            <Banner tone="blue" title="Copied from an earlier email">
              {copiedNote(draft)}
            </Banner>
          )}
          <ProblemBanner error={domains.error} title="Sending domains could not be loaded" />
          {domains.data && !verified.length && (
            <Banner
              tone="amber"
              title="No verified domain yet"
              action={
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              }
            >
              An email can only leave from a domain whose DNS records are verified.
            </Banner>
          )}
          <Quiet>
            Sender verification and organization approval are checked again before delivery.
            Accepted messages may be held when a sending restriction applies.
          </Quiet>
          <FieldRow>
            <Field label="From" error={problems.from}>
              <Input
                name="from"
                type="email"
                autoComplete="off"
                list="sender-domains"
                placeholder="hello@yourdomain.com"
                defaultValue={draft?.request.from}
                onChange={fixed('from')}
              />
            </Field>
            <datalist id="sender-domains">
              {verified.map(({ id, name }) => (
                <option key={id} value={`hello@${name}`} />
              ))}
            </datalist>
            <Field label="To" help="Separate multiple recipients with commas." error={problems.to}>
              <Input
                name="to"
                inputMode="email"
                autoComplete="off"
                placeholder="recipient@example.com"
                defaultValue={draft?.request.to.join(', ')}
                onChange={fixed('to')}
              />
            </Field>
            <Field label="Cc" error={problems.cc}>
              <Input
                name="cc"
                inputMode="email"
                autoComplete="off"
                defaultValue={draft?.request.cc?.join(', ')}
                onChange={fixed('cc')}
              />
            </Field>
            <Field label="Bcc" error={problems.bcc}>
              <Input
                name="bcc"
                inputMode="email"
                autoComplete="off"
                defaultValue={draft?.request.bcc?.join(', ')}
                onChange={fixed('bcc')}
              />
            </Field>
          </FieldRow>
          <Field label="Subject" error={problems.subject}>
            <Input
              name="subject"
              placeholder="A little update from us"
              defaultValue={draft?.request.subject}
              onChange={fixed('subject')}
            />
          </Field>
          <div className={styles.message}>
            <Segmented
              size="sm"
              label="Message format"
              value={format}
              className={styles.format}
              onValueChange={setFormat}
            >
              <Segment value="text">Plain text</Segment>
              <Segment value="html">HTML</Segment>
            </Segmented>
            <Field label="Message body" error={problems.body}>
              <Textarea
                name="body"
                rows={8}
                className={html ? styles.mono : ''}
                placeholder={html ? '<h1>Hello there</h1>' : 'Hello there,'}
                defaultValue={draft?.request.html ?? draft?.request.text}
                onChange={fixed('body')}
              />
            </Field>
          </div>
          <FieldRow>
            <Field label="Schedule" help="Leave empty to send now. Natural language uses UTC.">
              <Input name="scheduled_at" autoComplete="off" placeholder="in 2 hours" />
            </Field>
            <Field
              label="Traffic classification"
              help="Marketing requires platform approval and recipient unsubscribe support."
            >
              <Select value={traffic} disabled={pending} onValueChange={setTraffic}>
                <SelectItem value="default">Use approved organization default</SelectItem>
                <SelectItem value="transactional">Transactional</SelectItem>
                <SelectItem value="marketing">Marketing</SelectItem>
              </Select>
            </Field>
          </FieldRow>
          <div className={styles.attachments}>
            <div className={styles.attachmentsHead}>
              <div>
                <p className={styles.attachmentsTitle}>Attachments</p>
                <Quiet>
                  {limits
                    ? `${fileSize(limits.attachment_max_bytes)} combined, up to ${limits.attachment_max_count} files. Final MIME limit: ${fileSize(limits.mime_max_bytes)}.`
                    : capabilities.isPending
                      ? 'Loading configured attachment limits…'
                      : 'Attachment limits are unavailable. Retry before sending attachments, or remove them to send without attachments.'}
                </Quiet>
              </div>
              {!limits && !capabilities.isPending && (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={capabilities.isFetching}
                  onClick={() => void capabilities.refetch()}
                >
                  Retry attachment limits
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                leading={<Paperclip size={16} aria-hidden="true" />}
                onClick={() => picker.current?.click()}
              >
                Add files
              </Button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-label="Attachments"
                onChange={(event) => {
                  const added = Array.from(event.target.files ?? [], (file) => ({
                    id: String(nextFile.current++),
                    file,
                  }));
                  setFiles((current) => [...current, ...added]);
                  event.currentTarget.value = '';
                }}
              />
            </div>
            <UploadList
              label="Selected attachments"
              items={files.map(({ id, file }) => ({
                id,
                name: file.name,
                size: file.size,
                state: 'done',
                detail: fileSize(file.size),
              }))}
              onRemove={(id) => setFiles((current) => current.filter((item) => item.id !== id))}
            />
            {files.length > 0 && (
              <Quiet>
                {files.length} {files.length === 1 ? 'attachment' : 'attachments'} ·{' '}
                {fileSize(totalBytes)} selected
              </Quiet>
            )}
          </div>
          <ProblemBanner
            error={attachmentProblem ?? error}
            title={attachmentProblem ? 'Too much to attach' : 'The email was not sent'}
          />
          <ProblemBanner error={check.error} title="The email could not be checked" />
          {check.data && <EmailCheck result={check.data} />}
        </fieldset>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="outline"
          loading={check.isPending}
          disabled={pending || blocked}
          leading={<ListChecks size={16} aria-hidden="true" />}
          onClick={() => void runCheck()}
        >
          Check first
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          disabled={blocked}
          leading={<Send size={16} aria-hidden="true" />}
        >
          Send email
        </Button>
      </DialogFooter>
    </form>
  );
}

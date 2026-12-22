'use client';
import { Code, ListChecks, Send } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, useAction, useApi } from '../lib/api';
import type { ApiCall } from '../lib/request-code';
import { ApiRequestDialog } from './api-request';
import { ComposeAttachments, useAttachments } from './compose-attachments';
import { findProblems, listOf, readFile, type EmailDraft, type Problems } from './compose-parts';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { FieldRow } from './ds/form-layout';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { EmailCheck, type CheckResult } from './email-check';
import { readTags, tagText } from './email-filter';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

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
  const send = useAction<{ id: string }>('emails', 'POST', true, {
    successMessage: 'Email accepted for processing',
  });
  const check = useMutation({
    meta: { successMessage: false },
    mutationFn: (email: unknown) => api<CheckResult>('platform/emails/check', 'POST', email),
  });
  const settings = useApi<{ default_from?: string | null }>('platform/settings');
  const router = useRouter();
  const root = useRef<HTMLFormElement>(null);
  const attached = useAttachments();
  const [format, setFormat] = useState<'html' | 'text'>(draft?.request.html ? 'html' : 'text');
  const [bodies, setBodies] = useState({
    html: draft?.request.html ?? '',
    text: draft?.request.text ?? '',
  });
  const [traffic, setTraffic] = useState(draft?.trafficClass ?? 'default');
  const [code, setCode] = useState<ApiCall>();
  const [problems, setProblems] = useState<Problems>({});
  const [error, setError] = useState<unknown>();

  const html = format === 'html';
  const verified = domains.data?.filter(({ status }) => status === 'verified') ?? [];
  const { problem: attachmentProblem, blocked } = attached;
  const usual = draft?.request.from ? undefined : (settings.data?.default_from ?? undefined);

  useEffect(() => {
    const from = root.current?.querySelector<HTMLInputElement>('[name="from"]');
    if (from && usual && !from.value) from.value = usual;
  }, [usual]);

  const read = async (file: (file: File) => Promise<string> | string = readFile) => {
    const element = root.current!;
    const form = {
      ...Object.fromEntries(new FormData(element)),
      body: bodies.html.trim() || bodies.text.trim(),
    } as Record<string, unknown>;
    const found = findProblems(form);
    setProblems(found);
    const first = Object.entries(found).find(([, problem]) => problem)?.[0];
    if (first) {
      element.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const attachments = await Promise.all(
      attached.files.map(async ({ file: chosen }) => ({
        filename: chosen.name,
        content_type: chosen.type || 'application/octet-stream',
        content: await file(chosen),
      })),
    );
    const cc = listOf(form.cc);
    const bcc = listOf(form.bcc);
    const tags = readTags(String(form.tags ?? ''));
    const headers = draft?.request.headers ?? {};
    return {
      from: form.from,
      subject: form.subject,
      to: listOf(form.to),
      ...(cc.length && { cc }),
      ...(bcc.length && { bcc }),
      ...(draft?.request.reply_to?.length && { reply_to: draft.request.reply_to }),
      ...(bodies.html.trim() && { html: bodies.html }),
      ...(bodies.text.trim() && { text: bodies.text }),
      ...(Boolean(form.scheduled_at) && { scheduled_at: form.scheduled_at }),
      ...(traffic !== 'default' && { traffic_class: traffic }),
      ...(tags.length && { tags }),
      ...(Object.keys(headers).length && { headers }),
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
  const showCode = async () => {
    const email = await read(() => 'BASE64_OF_THE_FILE');
    if (!email) return;
    const { attachments, ...body } = email;
    setCode({
      method: 'POST',
      path: '/emails',
      idempotent: true,
      body: attachments.length ? { ...body, attachments } : body,
    });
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
        title={draft?.title ?? 'Send an email'}
        description="Send now or schedule for later. If something stops it, Flare holds the email and tells you why."
        closeDisabled={pending}
      />
      <DialogBody>
        <fieldset disabled={pending} className={styles.fields}>
          {draft?.note && (
            <Banner tone="blue" title={draft.note.title}>
              {draft.note.text}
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
          <FieldRow>
            <Field
              label="From"
              help={usual && `This environment sends from ${usual} by default.`}
              error={problems.from}
            >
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
                defaultValue={draft?.request.to?.join(', ')}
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
              onValueChange={(next) => setFormat(next as typeof format)}
            >
              <Segment value="text">Plain text</Segment>
              <Segment value="html">HTML</Segment>
            </Segmented>
            <Field
              label="Message body"
              error={problems.body}
              help={
                bodies.html.trim() && bodies.text.trim()
                  ? 'Both parts are sent: HTML, and plain text for mail apps that do not show HTML.'
                  : undefined
              }
            >
              <Textarea
                name="body"
                rows={8}
                className={html ? styles.mono : ''}
                placeholder={html ? '<h1>Hello there</h1>' : 'Hello there,'}
                value={bodies[format]}
                onChange={(event) => {
                  setBodies({ ...bodies, [format]: event.target.value });
                  fixed('body')();
                }}
              />
            </Field>
          </div>
          <FieldRow>
            <Field
              label="Schedule"
              help="Leave empty to send now. You can write “tomorrow at 9am”. Times are in UTC."
            >
              <Input name="scheduled_at" autoComplete="off" placeholder="in 2 hours" />
            </Field>
            <Field
              label="Kind of email"
              help="Marketing needs an approval, and a way to unsubscribe."
            >
              <Select value={traffic} disabled={pending} onValueChange={setTraffic}>
                <SelectItem value="default">The default of your organization</SelectItem>
                <SelectItem value="transactional">Transactional</SelectItem>
                <SelectItem value="marketing">Marketing</SelectItem>
              </Select>
            </Field>
            <Field
              label="Tags"
              help="To find and count these emails later. Separate with commas."
              error={problems.tags}
            >
              <Input
                name="tags"
                autoComplete="off"
                placeholder="category:receipt, order:1042"
                defaultValue={draft?.request.tags?.map(tagText).join(', ')}
                onChange={fixed('tags')}
              />
            </Field>
          </FieldRow>
          <ComposeAttachments {...attached} />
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
          variant="ghost"
          disabled={pending || blocked}
          leading={<Code size={16} aria-hidden="true" />}
          onClick={() => void showCode()}
        >
          Show as code
        </Button>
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
      {code && (
        <ApiRequestDialog
          open
          onOpenChange={() => setCode(undefined)}
          title="Send this email from your code"
          call={code}
        />
      )}
    </form>
  );
}

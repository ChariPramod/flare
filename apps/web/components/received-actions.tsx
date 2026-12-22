'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { replyRecipients, type ReceivedView } from '../lib/receiving';
import { ApiRequestButton } from './api-request';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Select, SelectItem } from './ds/select';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

export function ReplyDialog({
  id,
  view,
  received,
  open,
  onOpenChange,
}: {
  id: string;
  view: ReceivedView;
  received: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [text, setText] = useState('');
  const [everyone, setEveryone] = useState(false);
  const { to, others } = replyRecipients(view, received);
  const send = useAction(`platform/emails/receiving/${id}/reply`, 'POST', true, {
    successMessage: 'Reply sent',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || send.isPending) return;
    send.mutate(everyone ? { text, reply_all: true } : { text }, {
      onSuccess: () => {
        setText('');
        onOpenChange(false);
      },
    });
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !send.isPending && onOpenChange(next)}>
      <DialogContent>
        <form noValidate className={styles.dialogForm} onSubmit={submit}>
          <DialogHeader
            title={`Reply to ${to.join(', ')}`}
            description={`It goes out from ${received}, in the same conversation.`}
            closeDisabled={send.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Message">
                <Textarea
                  rows={7}
                  value={text}
                  disabled={send.isPending}
                  onChange={(event) => setText(event.target.value)}
                />
              </Field>
              {others.length > 0 && (
                <Checkbox
                  label="Reply to everyone"
                  description={`Also sends it to ${others.join(', ')}.`}
                  checked={everyone}
                  disabled={send.isPending}
                  onCheckedChange={(next) => setEveryone(next === true)}
                />
              )}
              <ProblemBanner title="The reply was not sent" error={send.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={send.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              variant="primary"
              disabled={!text.trim()}
              loading={send.isPending}
            >
              Send reply
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Simulated = { from: string; to: string; subject: string; text: string };
const sample: Simulated = {
  from: 'customer@example.com',
  to: 'support@',
  subject: 'A question about my order',
  text: 'Hello, where is my order?',
};

export function SimulateDialog({
  domains,
  loaded,
  open,
  onOpenChange,
  draft,
  onReceived,
}: {
  domains: { id: string; name: string }[];
  loaded: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft?: Partial<Simulated>;
  onReceived?: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <SimulateForm
          domains={domains}
          loaded={loaded}
          first={{ ...sample, ...draft }}
          onReceived={onReceived}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function SimulateForm({
  domains,
  loaded,
  first,
  onReceived,
  onDone,
}: {
  domains: { id: string; name: string }[];
  loaded: boolean;
  first: Simulated;
  onReceived?: (id: string) => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const [firstName = '', firstDomain = ''] = first.to.split('@');
  const [chosen, setChosen] = useState(firstDomain);
  const [name, setName] = useState(firstName);
  const [from, setFrom] = useState(first.from);
  const [subject, setSubject] = useState(first.subject);
  const [text, setText] = useState(first.text);
  const [problems, setProblems] = useState({ to: '', from: '' });
  const domain = chosen || domains[0]?.name || '';
  const simulate = useAction<{ id: string }>('platform/emails/receiving/simulate', 'POST', false, {
    successMessage: 'Email received',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!domain || simulate.isPending) return;
    const to = `${name.trim()}@${domain}`;
    const sentence = (problem: string | null) => (problem ? `${problem}.` : '');
    const found = { to: sentence(emailProblem(to)), from: sentence(emailProblem(from.trim())) };
    setProblems(found);
    if (found.to || found.from) return;
    simulate.mutate(
      { from: from.trim(), to, subject, text },
      {
        onSuccess: ({ id }) => {
          onDone();
          if (onReceived) onReceived(id);
          else router.push(`/inbound/${id}`);
        },
      },
    );
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Simulate email"
        description="Flare treats it like a real one: webhooks and team inboxes get it. It is not forwarded."
        closeDisabled={simulate.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          {loaded && !domains.length && (
            <Banner
              tone="amber"
              title="You have no domain yet"
              action={
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              }
            >
              Add one first. It does not have to be verified.
            </Banner>
          )}
          <Field label="From" error={problems.from}>
            <Input
              type="email"
              autoComplete="off"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </Field>
          {domains.length > 1 && (
            <Field label="Domain">
              <Select value={domain} onValueChange={setChosen}>
                {domains.map(({ id, name: value }) => (
                  <SelectItem key={id} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          <Field label="To" error={problems.to}>
            <Input
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={name}
              suffix={domain && `@${domain}`}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Subject">
            <Input value={subject} onChange={(event) => setSubject(event.target.value)} />
          </Field>
          <Field label="Message">
            <Textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
          <ProblemBanner title="The email was not received" error={simulate.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <ApiRequestButton
          size="md"
          label="Show as code"
          title="Simulate this email with the API"
          call={{
            method: 'POST',
            path: '/emails/receiving/simulate',
            body: { from: from.trim(), to: `${name.trim()}@${domain}`, subject, text },
          }}
        />
        <DialogClose asChild>
          <Button variant="outline" disabled={simulate.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!domain} loading={simulate.isPending}>
          Receive it
        </Button>
      </DialogFooter>
    </form>
  );
}

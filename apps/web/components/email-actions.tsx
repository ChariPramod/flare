'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { date, useAction } from '../lib/api';
import type { EmailRequest } from './compose-email';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Segment, Segmented } from './ds/segmented';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field } from './ds/text-field';
import { ProblemBanner, Quiet } from './sending-parts';
import styles from './sending.module.css';

const bare = (address: string) => (address.match(/<([^<>]+)>$/)?.[1] ?? address).trim();
const sameList = (one: string[], other: string[]) =>
  one.length === other.length && one.every((item, index) => item === other[index]);

export function ResendDialog({
  id,
  request,
  open,
  onOpenChange,
  onEdit,
}: {
  id: string;
  request: EmailRequest;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit?: () => void;
}) {
  const router = useRouter();
  const first = request.to.map(bare);
  const [to, setTo] = useState(first);
  const send = useAction<{ id: string }>(`platform/emails/${id}/resend`, 'POST', true, {
    successMessage: 'Email sent again',
  });
  const unchanged = sameList(to, first);
  const copies = [...(request.cc ?? []), ...(request.bcc ?? [])].length;
  const ready = to.length > 0 && !to.some(emailProblem);
  const change = (next: boolean) => {
    if (send.isPending) return;
    if (next) {
      setTo(first);
      send.reset();
    }
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <form
          noValidate
          className={styles.dialogForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || send.isPending) return;
            send.mutate(unchanged ? {} : { to }, {
              onSuccess: (sent) => {
                onOpenChange(false);
                router.push(`/emails/${sent.id}`);
              },
            });
          }}
        >
          <DialogHeader
            title="Send this email again"
            description="It goes out as a new email, with the same content and attachments."
            closeDisabled={send.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field
                label="To"
                help={
                  copies === 0
                    ? undefined
                    : unchanged
                      ? 'The Cc and Bcc recipients get it too.'
                      : 'With other recipients, nobody in Cc or Bcc gets it.'
                }
              >
                <TagInput values={to} onValuesChange={setTo} label="Recipients" />
              </Field>
              <ProblemBanner title="The email was not sent" error={send.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            {onEdit && (
              <Button variant="ghost" disabled={send.isPending} onClick={onEdit}>
                Change the content first
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={!ready} loading={send.isPending}>
              Send again
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const spans = [
  { value: '1 hour', label: '1 hour' },
  { value: '24 hours', label: '1 day' },
  { value: '48 hours', label: '2 days' },
];

export function ShareDialog({
  id,
  open,
  onOpenChange,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [span, setSpan] = useState('24 hours');
  const share = useAction<{ url: string; expires_at: string }>(
    `platform/emails/${id}/share`,
    'POST',
    false,
    { successMessage: false },
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) share.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader
          title="Share this email"
          description="Anyone with the link can read the email without signing in, until the link expires."
        />
        <DialogBody>
          <div className={styles.fields}>
            <Segmented
              label="The link works for"
              value={span}
              onValueChange={(next) => {
                setSpan(next);
                share.reset();
              }}
            >
              {spans.map(({ value, label }) => (
                <Segment key={value} value={value}>
                  {label}
                </Segment>
              ))}
            </Segmented>
            {share.data && (
              <div className={styles.shared}>
                <output className={styles.url} aria-label="Link to the email">
                  {share.data.url}
                </output>
                <Quiet>
                  Works until {date(share.data.expires_at)}. It cannot be turned off earlier.
                </Quiet>
              </div>
            )}
            <ProblemBanner title="The link was not created" error={share.error} />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
          {share.data ? (
            <CopyButton labelled variant="primary" label="Copy link" value={share.data.url} />
          ) : (
            <Button
              variant="primary"
              loading={share.isPending}
              onClick={() => share.mutate({ expires_in: span })}
            >
              Create link
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

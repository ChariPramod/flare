'use client';
import { useState } from 'react';
import { duration, pretty, useAction } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Checkbox } from '../ds/checkbox';
import { CodeBlock } from '../ds/code-block';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '../ds/dialog';
import { Select, SelectItem } from '../ds/select';
import { formatNumber } from '../ds/motion';
import { Field } from '../ds/text-field';
import { withCode } from '../monitoring/parts';
import { useEventTypes } from './event-picker';
import styles from './operations.module.css';
import { listenersOf, webhookName, type Webhook } from './webhook-data';

type TestAnswer = {
  delivered: boolean;
  http_status_code: number | null;
  response: string | null;
  error: string | null;
  latency_ms: number | null;
};
const connectionTest = 'webhook.test';

export function TestDialog({
  webhooks,
  event: first = connectionTest,
  onClose,
}: {
  webhooks: Webhook[];
  event?: string;
  onClose: () => void;
}) {
  const [target, setTarget] = useState((listenersOf(webhooks, first)[0] ?? webhooks[0]!).id);
  const [type, setType] = useState(first);
  const types = useEventTypes().data?.data ?? [];
  const event = types.find((item) => item.type === type);
  const test = useAction<TestAnswer>(`platform/webhooks/${target}/test`, 'POST', false, {
    successMessage: false,
  });
  const answer = test.data;
  return (
    <Dialog open onOpenChange={(open) => !open && !test.isPending && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title="Send a test event"
          description="Flare sends one signed event now and shows what your server answers."
        />
        <DialogBody>
          <div className={styles.form}>
            {webhooks.length > 1 && (
              <Field label="Endpoint" help={webhooks.find(({ id }) => id === target)?.endpoint}>
                <Select
                  value={target}
                  onValueChange={(next) => {
                    setTarget(next);
                    test.reset();
                  }}
                >
                  {webhooks.map((webhook) => (
                    <SelectItem key={webhook.id} value={webhook.id}>
                      {webhookName(webhook)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Event" help={event?.description ?? 'A connection test.'}>
              <Select
                value={type}
                onValueChange={(next) => {
                  setType(next);
                  test.reset();
                }}
              >
                {(types.length ? types.map((item) => item.type) : [connectionTest]).map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            {test.error && (
              <Banner tone="red" title="The test was not sent">
                {withCode(test.error.message)}
              </Banner>
            )}
            {answer && (
              <div className={styles.form}>
                <Banner
                  tone={answer.delivered ? 'sage' : 'red'}
                  title={
                    answer.http_status_code === null
                      ? 'Your server did not answer'
                      : `Your server answered ${answer.http_status_code}`
                  }
                >
                  {[
                    answer.error,
                    answer.latency_ms !== null && `It took ${duration(answer.latency_ms)}.`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Banner>
                {answer.response && <CodeBlock language="response" code={answer.response} />}
              </div>
            )}
            {event && !answer && <CodeBlock language="json" code={pretty(event.sample)} />}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={test.isPending} onClick={onClose}>
            {answer ? 'Done' : 'Cancel'}
          </Button>
          <Button variant="primary" loading={test.isPending} onClick={() => test.mutate({ type })}>
            {answer || test.error ? 'Send again' : 'Send test event'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Resumed = { queued: number; has_more: boolean; next_from: string | null };

export function ResumeDialog({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const [missed, setMissed] = useState(true);
  const [sent, setSent] = useState<number>();
  const [next, setNext] = useState<string | null>(null);
  const resume = useAction<Resumed>(`platform/webhooks/${webhook.id}/resume`, 'POST', false, {
    successMessage: 'Webhook resumed',
  });
  const rest = useAction<Resumed>(`platform/webhooks/${webhook.id}/replay`, 'POST', false, {
    successMessage: false,
  });
  const done = ({ queued, has_more, next_from }: Resumed) => {
    if (!missed) return onClose();
    setSent((sent ?? 0) + queued);
    setNext(has_more ? next_from : null);
  };
  const busy = resume.isPending || rest.isPending;
  const error = resume.error ?? rest.error;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader
          title={
            sent === undefined
              ? `Resume “${webhookName(webhook)}”?`
              : `“${webhookName(webhook)}” is on again`
          }
          description={webhook.disabled_reason ?? undefined}
        />
        <DialogBody>
          <div className={styles.form}>
            {sent === undefined ? (
              <Checkbox
                label="Also send what it missed"
                description="Every event since the first failure, with the same event ID as before. Your server may skip the ones it knows."
                checked={missed}
                onCheckedChange={(on) => setMissed(on === true)}
              />
            ) : (
              <p role="status">
                {sent
                  ? `${formatNumber(sent)} missed ${sent === 1 ? 'event is' : 'events are'} on the way.`
                  : 'It missed no events.'}
                {next && ' There are more. Flare queues them in parts.'}
              </p>
            )}
            {error && <Banner tone="red">{withCode(error.message)}</Banner>}
          </div>
        </DialogBody>
        <DialogFooter>
          {sent === undefined ? (
            <>
              <Button variant="outline" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() => resume.mutate({ replay_missed: missed }, { onSuccess: done })}
              >
                Resume
              </Button>
            </>
          ) : (
            <>
              {next && (
                <Button
                  loading={busy}
                  onClick={() => rest.mutate({ status: 'missed', from: next }, { onSuccess: done })}
                >
                  Send the next part
                </Button>
              )}
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

'use client';
import { useState } from 'react';
import { ApiError, pretty, useAction, useApi } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '../ds/dialog';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { Field } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { ReadError, withCode } from '../monitoring/parts';
import styles from './operations.module.css';
import { fillBody, inAddress, lengthOf, logIn, readChanges, readPart } from './replay-data';

export type LogDetail = {
  id: string;
  method: string;
  endpoint: string;
  response_status: number;
  latency_ms: number;
  user_agent: string | null;
  api_key: { id: string; name: string } | null;
  query: Record<string, unknown>;
  request_body: unknown;
  response_body: unknown;
  created_at: string;
};
type Curl = { curl: string; missing: string[]; warning: string | null };
type Replayed = {
  log_id: string;
  succeeded: boolean;
  response_status: number;
  response: unknown;
};

const reasonOf = (response: unknown) =>
  String((response as { message?: unknown } | null)?.message ?? 'Read the answer below.');

const useCurl = (id: string) => useApi<Curl>(`platform/logs/${encodeURIComponent(id)}/curl`);

export function CurlPart({ id }: { id: string }) {
  const query = useCurl(id);
  return (
    <section className={styles.part}>
      <h3>Run it yourself</h3>
      <ReadError query={query} />
      {!query.error && (
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={4} />}>
          {query.data && (
            <div className={styles.part}>
              {query.data.warning && <Banner tone="amber">{withCode(query.data.warning)}</Banner>}
              <CodeBlock language="cURL" code={query.data.curl} />
              {query.data.missing.length > 0 && (
                <p>
                  Flare does not store content or secrets. Fill in{' '}
                  {query.data.missing.map((name, index) => (
                    <span key={name}>
                      {index > 0 && ', '}
                      <code>{name}</code>
                    </span>
                  ))}{' '}
                  before you run it.
                </p>
              )}
            </div>
          )}
        </SkeletonSwap>
      )}
    </section>
  );
}

function Refusal({
  error,
  busy,
  onForce,
  onOpen,
}: {
  error: Error;
  busy: boolean;
  onForce: () => void;
  onOpen: (id: string) => void;
}) {
  const { name, message } = error instanceof ApiError ? error.body : {};
  const reason = String(message ?? error.message);
  if (name === 'outcome_unknown')
    return (
      <Banner tone="amber" title="It may have worked the first time">
        <div className={styles.form}>
          <span>{withCode(reason)} Check first whether the email or the item exists.</span>
          <span className={styles.buttons}>
            <Button size="sm" loading={busy} onClick={onForce}>
              I checked, send it
            </Button>
          </span>
        </div>
      </Banner>
    );
  const worked = logIn(reason);
  if (name === 'already_succeeded')
    return (
      <Banner tone="blue" title="This request already worked on a later try">
        <div className={styles.form}>
          <span>Sending it once more repeats what it did.</span>
          <span className={styles.buttons}>
            {worked && (
              <Button size="sm" onClick={() => onOpen(worked)}>
                See the one that worked
              </Button>
            )}
            <Button size="sm" variant="ghost" loading={busy} onClick={onForce}>
              Repeat it on purpose
            </Button>
          </span>
        </div>
      </Banner>
    );
  return (
    <Banner tone="red" title="It was not sent">
      {withCode(error.message)}
    </Banner>
  );
}

export function ReplayDialog({
  log,
  onOpen,
  onClose,
}: {
  log: LogDetail;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const curl = useCurl(log.id);
  const missing = curl.data?.missing ?? [];
  const address = missing.filter(inAddress);
  const fields = missing.filter((name) => !inAddress(name));
  const [given, setGiven] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState('');
  const [tried, setTried] = useState(false);
  const replay = useAction<Replayed>(`platform/logs/${log.id}/replay`, 'POST', false, {
    successMessage: false,
  });
  const changes = readChanges(extra);
  const empty = fields.filter((name) => !given[name]?.trim());
  const answer = replay.data;
  const editable =
    log.request_body !== null &&
    typeof log.request_body === 'object' &&
    !Array.isArray(log.request_body);
  const send = (force = false) => {
    setTried(true);
    if (empty.length || !changes) return;
    const filled = fields.length ? fillBody(log.request_body, given) : undefined;
    const body = extra.trim() ? { ...(filled as object), ...changes } : filled;
    replay.mutate({
      ...(body !== undefined && { body }),
      ...(force && { new_idempotency_key: true }),
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !replay.isPending && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title="Send this request again"
          description={`Flare runs ${log.method} ${log.endpoint} now, with your access. If it works it is real: an email goes out, an item is made.`}
        />
        <DialogBody>
          <SkeletonSwap loading={curl.isPending} skeleton={<SkeletonText lines={4} />}>
            {answer ? (
              <div className={styles.form}>
                <Banner
                  tone={answer.succeeded ? 'sage' : 'red'}
                  title={
                    answer.succeeded
                      ? `It worked this time, with ${answer.response_status}`
                      : `It failed again, with ${answer.response_status}`
                  }
                >
                  {!answer.succeeded && withCode(reasonOf(answer.response))}
                </Banner>
                {answer.response !== null && (
                  <CodeBlock language="json" code={pretty(answer.response)} />
                )}
              </div>
            ) : address.length ? (
              <Banner tone="amber" title="Flare cannot send this one">
                A part of its address was secret, so it was not stored. Use the cURL command and
                fill that part in.
              </Banner>
            ) : (
              <form
                id="replay"
                noValidate
                className={styles.form}
                onSubmit={(event) => {
                  event.preventDefault();
                  send();
                }}
              >
                <ReadError query={curl} />
                {fields.length > 0 && (
                  <p className={styles.basis}>
                    Flare does not store content or secrets. Enter what was in these fields.
                  </p>
                )}
                {fields.map((name) => {
                  const length = lengthOf(readPart(log.request_body, name));
                  return (
                    <Field
                      key={name}
                      label={<code>{name}</code>}
                      help={
                        /^attachments\.\d+\.content$/.test(name)
                          ? 'The file as Base64 text.'
                          : length !== undefined && `It had ${length} characters.`
                      }
                      error={tried && !given[name]?.trim() && `Enter \u201c${name}\u201d`}
                    >
                      <Textarea
                        rows={3}
                        spellCheck={false}
                        value={given[name] ?? ''}
                        onChange={(event) => setGiven({ ...given, [name]: event.target.value })}
                      />
                    </Field>
                  );
                })}
                {editable && (
                  <Field
                    label="Change other fields"
                    optional
                    help="As JSON. Each field replaces the one in the request."
                    error={
                      tried && !changes && 'Enter a JSON object, for example {"subject": "Hello"}'
                    }
                  >
                    <Textarea
                      rows={2}
                      spellCheck={false}
                      placeholder='{"subject": "Hello"}'
                      value={extra}
                      onChange={(event) => setExtra(event.target.value)}
                    />
                  </Field>
                )}
                {replay.error && (
                  <Refusal
                    error={replay.error}
                    busy={replay.isPending}
                    onForce={() => send(true)}
                    onOpen={onOpen}
                  />
                )}
              </form>
            )}
          </SkeletonSwap>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={replay.isPending} onClick={onClose}>
            {answer ? 'Done' : 'Cancel'}
          </Button>
          {answer ? (
            <Button variant="primary" onClick={() => onOpen(answer.log_id)}>
              Open the new request
            </Button>
          ) : (
            !address.length && (
              <Button
                type="submit"
                form="replay"
                variant="primary"
                disabled={curl.isPending}
                loading={replay.isPending}
              >
                Send again
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

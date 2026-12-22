'use client';

import { useState, type FormEvent } from 'react';
import { api, ApiError, useApi, type Session } from '../../lib/api';
import { messageOf } from '../audience-parts';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { Field, Input, PasswordInput } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { WithCode } from '../sending-parts';
import styles from './people.module.css';
import type { Integration } from './providers';
import { addressRefusal, outcomeOf, targetOf, type TrialResult } from './trial';

export function SendTrial({
  row,
  provider,
  open,
  close,
  replaceCredentials,
}: {
  row: Integration;
  provider: string;
  open: boolean;
  close: () => void;
  replaceCredentials: () => void;
}) {
  const session = useApi<Session>('session');
  const [typed, setTyped] = useState<string>();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TrialResult>();
  const [problem, setProblem] = useState<unknown>();
  const unverified =
    problem instanceof ApiError && problem.body.code === 'domain_unverified' ? problem : undefined;
  const refused = problem instanceof ApiError && addressRefusal(problem.status, problem.body);
  const email = row.channel === 'email';
  const { label, placeholder, help } = targetOf(row.channel);
  const to = typed ?? (email ? (session.data?.user.email ?? '') : '');
  const leave = () => {
    if (busy) return;
    setTyped(undefined);
    setChecked(false);
    setResult(undefined);
    setProblem(undefined);
    close();
  };
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const input = event.currentTarget.querySelector('input');
    setChecked(true);
    if (!to.trim()) {
      input?.focus();
      return;
    }
    setBusy(true);
    setResult(undefined);
    setProblem(undefined);
    try {
      setResult(
        await api<TrialResult>(`platform/integrations/${row.id}/test`, 'POST', { to: to.trim() }),
      );
    } catch (error) {
      setProblem(error);
      if (error instanceof ApiError && addressRefusal(error.status, error.body)) input?.focus();
    } finally {
      setBusy(false);
    }
  };
  const field = {
    value: to,
    placeholder,
    readOnly: busy,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setTyped(event.target.value);
      if (refused) setProblem(undefined);
    },
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && leave()}>
      <DialogContent>
        <DialogHeader
          title={`Test ${row.name}`}
          description={
            email
              ? 'This sends one real email to the address below. It counts against your sending limits.'
              : `This sends one real message through ${provider} to the ${label.toLowerCase()} below. It counts against your sending limits.`
          }
          closeDisabled={busy}
        />
        <form noValidate className={styles.dialogForm} onSubmit={(event) => void send(event)}>
          <DialogBody>
            <div className={styles.fields}>
              <Field
                label={label}
                help={help}
                error={
                  checked && !to.trim() ? (
                    `Enter the ${label.toLowerCase()}.`
                  ) : refused ? (
                    <WithCode text={refused} />
                  ) : undefined
                }
              >
                {row.channel === 'chat' ? (
                  <PasswordInput autoComplete="off" {...field} />
                ) : (
                  <Input
                    autoComplete="off"
                    spellCheck={false}
                    inputMode={email ? 'email' : row.channel === 'sms' ? 'tel' : undefined}
                    {...field}
                  />
                )}
              </Field>
              <p className={styles.quiet}>
                It says: “This is a test message from Flare. Your integration works.”
              </p>
              {result && (
                <Outcome
                  result={result}
                  provider={email ? 'Flare' : provider}
                  replaceCredentials={() => {
                    leave();
                    replaceCredentials();
                  }}
                />
              )}
              {problem !== undefined && !refused && (
                <Banner tone="red" title="The test was not accepted">
                  <WithCode
                    text={unverified ? String(unverified.body.message) : messageOf(problem)}
                  />
                  {unverified && (
                    <>
                      {' '}
                      <TextLink href="/domains">Open domains</TextLink>
                    </>
                  )}
                </Banner>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                {result ? 'Done' : 'Cancel'}
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              {result ? 'Send again' : 'Send the test'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Outcome({
  result,
  provider,
  replaceCredentials,
}: {
  result: TrialResult;
  provider: string;
  replaceCredentials: () => void;
}) {
  const { tone, title, text, credentials } = outcomeOf(result, provider);
  const { response, email_id, message_id, status } = result;
  const body = response?.body;
  return (
    <>
      <Banner
        tone={tone}
        title={title}
        action={
          credentials ? (
            <Button size="sm" variant="outline" onClick={replaceCredentials}>
              Change credentials
            </Button>
          ) : undefined
        }
      >
        {text}
        {status === 'suppressed' && (
          <>
            {' '}
            <TextLink href="/suppressions">See suppressions</TextLink>
          </>
        )}
        {status === 'queued' && email_id && (
          <>
            {' '}
            <TextLink href={`/emails/${email_id}`}>Open the email</TextLink>
          </>
        )}
      </Banner>
      {response && (
        <div className={styles.answer}>
          <p className={styles.quiet}>
            {provider} answered with status {response.status} in {response.duration_ms} ms
            {message_id && (
              <>
                , message <code className={styles.mono}>{message_id}</code>
              </>
            )}
            .
          </p>
          {body !== null && body !== undefined && body !== '' && (
            <CodeBlock
              className={styles.answerBody}
              language="Answer"
              code={typeof body === 'string' ? body : JSON.stringify(body, null, 2)}
            />
          )}
        </div>
      )}
    </>
  );
}

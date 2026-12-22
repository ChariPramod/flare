'use client';
import { Download } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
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
import { SettingList, SettingRow } from './ds/form-layout';
import { OtpInput } from './ds/otp-input';
import { SectionCard } from './ds/page-layout';
import { StepPanel, Stepper } from './ds/stepper';
import { Field, Input, PasswordInput } from './ds/text-field';
import { ProblemBanner } from './sending-parts';
import { qrGrid, qrPath } from './settings-qr';
import { focusFirstField } from './first-field';
import styles from './settings.module.css';

export function TwoFactor({ enabled }: { enabled: boolean }) {
  const [adding, setAdding] = useState(false);
  const [holding, setHolding] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <SectionCard
      id="security"
      role="region"
      aria-label="Two-factor authentication"
      title="Two-factor authentication"
      className={styles.anchor}
      action={
        <StatusPill tone={enabled ? 'sage' : 'neutral'}>
          {enabled ? 'Enabled' : 'Not enabled'}
        </StatusPill>
      }
    >
      <SettingList>
        <SettingRow
          label="Authenticator app"
          description={
            enabled
              ? 'You sign in with your password and a code from your app. Turn it off, then on again, to move to a new phone or get new recovery codes.'
              : 'Ask for a code from your phone after your password, so a stolen password is not enough.'
          }
        >
          {enabled ? (
            <Button variant="outline" onClick={() => setRemoving(true)}>
              Turn off
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setAdding(true)}>
              Set up two-factor
            </Button>
          )}
        </SettingRow>
      </SettingList>
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!holding) setAdding(open);
        }}
      >
        <DialogContent
          onOpenAutoFocus={focusFirstField}
          size="wide"
          onInteractOutside={(event) => event.preventDefault()}
        >
          <SetUp
            onHold={setHolding}
            onDone={() => {
              setHolding(false);
              setAdding(false);
            }}
          />
        </DialogContent>
      </Dialog>
      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <TurnOff onDone={() => setRemoving(false)} />
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

const steps = [{ label: 'Password' }, { label: 'App' }, { label: 'Recovery' }];

function SetUp({ onHold, onDone }: { onHold: (holding: boolean) => void; onDone: () => void }) {
  const start = useAction<{ secret: string; uri: string }>('auth/mfa/setup', 'POST', false, {
    successMessage: false,
  });
  const enable = useAction<{ recovery_codes: string[] }>('auth/mfa/enable', 'POST', false, {
    successMessage: 'Two-factor authentication enabled',
  });
  const form = useId();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const codes = enable.data?.recovery_codes;
  const current = codes ? 2 : start.data ? 1 : 0;
  const confirm = (value: string) => {
    if (enable.isPending || value.length < 6) return;
    enable.mutate({ code: value }, { onSuccess: () => onHold(true), onError: () => setCode('') });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (current === 1) confirm(code);
    else if (password && !start.isPending)
      start.mutate({ password }, { onSuccess: () => setPassword('') });
  };
  return (
    <>
      <DialogHeader
        title={codes ? 'Save these recovery codes' : 'Set up two-factor authentication'}
        description={
          codes
            ? 'Each code signs you in once if you lose your phone. They are shown only now.'
            : current
              ? 'Scan the picture with your authenticator app, then type the code it shows.'
              : 'First, confirm it is you.'
        }
        close={!codes}
        closeDisabled={start.isPending || enable.isPending}
      />
      <DialogBody>
        <div className={styles.stack}>
          <Stepper label="Two-factor setup, steps" steps={steps} current={current} />
          <StepPanel step={current}>
            {codes ? (
              <RecoveryCodes codes={codes} />
            ) : (
              <form method="post" id={form} noValidate className={styles.fields} onSubmit={submit}>
                {start.data ? (
                  <>
                    <Connect {...start.data} />
                    <Field
                      label="Six-digit code"
                      help="The code changes every 30 seconds."
                      error={enable.error && <span role="alert">{enable.error.message}</span>}
                    >
                      <OtpInput
                        autoFocus
                        value={code}
                        disabled={enable.isPending}
                        onValueChange={(value) => {
                          if (enable.error) enable.reset();
                          setCode(value);
                        }}
                        onComplete={confirm}
                      />
                    </Field>
                  </>
                ) : (
                  <Field
                    label="Current password"
                    error={start.error && <span role="alert">{start.error.message}</span>}
                  >
                    <PasswordInput
                      value={password}
                      onChange={(event) => {
                        if (start.error) start.reset();
                        setPassword(event.target.value);
                      }}
                    />
                  </Field>
                )}
              </form>
            )}
          </StepPanel>
        </div>
      </DialogBody>
      <DialogFooter>
        {codes ? (
          <Button variant="primary" onClick={onDone}>
            I’ve saved my codes
          </Button>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="outline" disabled={start.isPending || enable.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              form={form}
              variant="primary"
              disabled={current ? code.length < 6 : !password}
              loading={start.isPending || enable.isPending}
            >
              {current ? 'Enable two-factor authentication' : 'Set up authenticator'}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function Connect({ secret, uri }: { secret: string; uri: string }) {
  const grid = useMemo(() => qrGrid(uri), [uri]);
  const size = (grid?.length ?? 0) + 8;
  return (
    <div className={grid ? styles.connect : undefined}>
      {grid && (
        <svg
          role="img"
          aria-label="QR code for your authenticator app"
          viewBox={`-4 -4 ${size} ${size}`}
          shapeRendering="crispEdges"
          className={styles.qr}
        >
          <path d={qrPath(grid)} fill="currentColor" />
        </svg>
      )}
      <div className={styles.how}>
        <p className={styles.quiet}>
          No camera? Add an account by hand in your app, choose time-based codes, and use this key:
        </p>
        <div className={styles.key}>
          <code data-slot="authenticator-key">
            {(secret.match(/.{1,4}/g) ?? []).map((part, index) => (
              <span key={index}>{part}</span>
            ))}
          </code>
          <CopyButton value={secret} label="Copy authenticator secret" size="xs" />
        </div>
      </div>
    </div>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => list.current?.focus({ preventScroll: true }), []);
  const all = codes.join('\n');
  const download = () => {
    const address = URL.createObjectURL(new Blob([`${all}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = address;
    link.download = 'flare-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(address);
  };
  return (
    <div className={styles.fields}>
      <ul ref={list} tabIndex={-1} aria-label="Recovery codes" className={styles.recovery}>
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className={styles.buttons}>
        <CopyButton value={all} label="Copy all codes" labelled variant="outline" size="sm" />
        <Button
          variant="outline"
          size="sm"
          leading={<Download size={16} aria-hidden="true" />}
          onClick={download}
        >
          Download
        </Button>
      </div>
      <Banner tone="amber">
        Keep them in a password manager, not on the phone that has your authenticator app.
      </Banner>
    </div>
  );
}

function TurnOff({ onDone }: { onDone: () => void }) {
  const disable = useAction('auth/mfa/disable', 'POST', false, {
    successMessage: 'Two-factor authentication disabled',
  });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <form
      method="post"
      noValidate
      className={styles.dialogForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (password && code)
          disable.mutate({ password, code: code.trim() }, { onSuccess: onDone });
      }}
    >
      <DialogHeader
        title="Turn off two-factor authentication?"
        description="Your password alone will be enough to sign in, and your recovery codes stop working."
        closeDisabled={disable.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Current password">
            <PasswordInput value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          <Field
            label="Authenticator or recovery code"
            help="A code you just used to sign in does not work twice. Wait for the next one."
          >
            <Input
              mono
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <ProblemBanner title="Two-factor is still on" error={disable.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={disable.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          variant="danger"
          disabled={!password || !code}
          loading={disable.isPending}
        >
          Disable two-factor authentication
        </Button>
      </DialogFooter>
    </form>
  );
}

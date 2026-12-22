'use client';
import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { SettingList, SettingRow } from './ds/form-layout';
import { SectionCard } from './ds/page-layout';
import { Field, PasswordInput } from './ds/text-field';
import { toast } from './ds/toast';
import { ProblemBanner } from './sending-parts';
import { TwoFactor } from './settings-two-factor';
import styles from './settings.module.css';

const shortest = 12;

export function Security({ email, twoFactor }: { email: string; twoFactor: boolean }) {
  const [changing, setChanging] = useState(false);
  return (
    <SectionCard
      id="security"
      role="region"
      aria-label="Security"
      title="Security"
      className={styles.anchor}
    >
      <SettingList className={styles.rows}>
        <SettingRow label="Password" description="Changing it signs you out on every other device.">
          <Button variant="outline" onClick={() => setChanging(true)}>
            Change password
          </Button>
        </SettingRow>
        <TwoFactor enabled={twoFactor} />
      </SettingList>
      <Dialog open={changing} onOpenChange={setChanging}>
        <DialogContent
          onOpenAutoFocus={(event) => {
            const field = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
              'input[type="password"]',
            );
            event.preventDefault();
            field?.focus();
          }}
        >
          <ChangePassword email={email} onDone={() => setChanging(false)} />
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

function ChangePassword({ email, onDone }: { email: string; onDone: () => void }) {
  const change = useAction<{ sessions_revoked: number }>('platform/me/password', 'POST', false, {
    successMessage: false,
  });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [problem, setProblem] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!current || change.isPending) return;
    if (next.length < shortest) return setProblem(`Use at least ${shortest} characters.`);
    if (next === current) return setProblem('This is the password you have now.');
    change.mutate(
      { current_password: current, new_password: next },
      {
        onSuccess: ({ sessions_revoked: ended }) => {
          toast.success('Password changed', {
            description: ended
              ? `${ended} other ${ended === 1 ? 'device was' : 'devices were'} signed out.`
              : undefined,
          });
          onDone();
        },
      },
    );
  };
  return (
    <form method="post" noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Change your password"
        description="You stay signed in here. Every other device has to sign in again."
        closeDisabled={change.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <input
            hidden
            readOnly
            type="text"
            name="username"
            autoComplete="username"
            value={email}
          />
          <Field label="Current password">
            <PasswordInput value={current} onChange={(event) => setCurrent(event.target.value)} />
          </Field>
          <Field label="New password" help={`At least ${shortest} characters.`} error={problem}>
            <PasswordInput
              autoComplete="new-password"
              maxLength={256}
              value={next}
              onChange={(event) => {
                setNext(event.target.value);
                setProblem('');
              }}
            />
          </Field>
          <ProblemBanner title="Your password was not changed" error={change.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={change.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          variant="primary"
          disabled={!current || !next}
          loading={change.isPending}
        >
          Change password
        </Button>
      </DialogFooter>
    </form>
  );
}

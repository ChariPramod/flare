'use client';
import { Pencil } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAction, type Session } from '../lib/api';
import { Avatar } from './ds/avatar';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { SectionCard } from './ds/page-layout';
import { Field, Input } from './ds/text-field';
import { focusFirstField } from './first-field';
import { ProblemBanner } from './sending-parts';
import styles from './settings.module.css';

export function Profile({ session }: { session: Session }) {
  const { user } = session;
  const [renaming, setRenaming] = useState(false);
  return (
    <SectionCard
      id="profile"
      title="Profile"
      description="Your team sees your name on the team page and in the audit log."
      className={styles.anchor}
      action={
        <Button
          size="sm"
          variant="outline"
          leading={<Pencil size={16} aria-hidden="true" />}
          onClick={() => setRenaming(true)}
        >
          Change name
        </Button>
      }
    >
      <div className={styles.person}>
        <Avatar name={user.name} size="lg" decorative />
        <div>
          <p className={styles.name}>{user.name}</p>
          <p className={styles.quiet}>{user.email}</p>
        </div>
      </div>
      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <Rename current={user.name} onDone={() => setRenaming(false)} />
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

function Rename({ current, onDone }: { current: string; onDone: () => void }) {
  const rename = useAction('platform/me', 'PATCH', false, { successMessage: 'Name changed' });
  const [name, setName] = useState(current);
  const [problem, setProblem] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    if (!name.trim()) return setProblem('Enter your name.');
    if (name.trim() === current) return onDone();
    rename.mutate({ name: name.trim() }, { onSuccess: onDone });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Change your name"
        description="Your team sees it on the team page and in the audit log."
        closeDisabled={rename.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Name" error={problem}>
            <Input
              autoComplete="name"
              maxLength={120}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setProblem('');
              }}
            />
          </Field>
          <ProblemBanner title="Your name was not changed" error={rename.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={rename.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={rename.isPending}>
          Save name
        </Button>
      </DialogFooter>
    </form>
  );
}

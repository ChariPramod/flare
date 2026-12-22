'use client';
import { Pencil } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAction, useApi, type Session } from '../lib/api';
import { suspensionReason, type SendingPolicy } from '../lib/campaign-home';
import { DeliveryMode } from './delivery-mode';
import { Avatar } from './ds/avatar';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { Field, Input } from './ds/text-field';
import { focusFirstField } from './first-field';
import { roleLabel, roles } from './navigation';
import { ProblemBanner } from './sending-parts';
import { AuditLog } from './settings-audit-log';
import { Security } from './settings-security';
import { Sessions } from './settings-sessions';
import styles from './settings.module.css';

export function AccountSettings({ session }: { session: Session }) {
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  return (
    <PageBody width="form">
      <PageHeader
        title="Settings"
        description="Your account, how email leaves, and who did what."
      />
      {policy.data?.state === 'suspended' && (
        <section aria-label="Sending is paused">
          <Banner tone="amber" title="Sending is paused">
            The hosting team paused sending for your workspace. Contact them to resume.
            {policy.data.suspension_reason && (
              <> Reason: {suspensionReason(policy.data.suspension_reason)}</>
            )}
          </Banner>
        </section>
      )}
      <Profile session={session} />
      <Security email={session.user.email} twoFactor={session.user.mfa_enabled} />
      <Sessions />
      <div id="sending" className={styles.anchor}>
        <DeliveryMode session={session} />
      </div>
      <AuditLog session={session} />
    </PageBody>
  );
}

function Profile({ session }: { session: Session }) {
  const { user, principal, organizations } = session;
  const workspace = organizations.find(({ id }) => id === principal.orgId);
  const [renaming, setRenaming] = useState(false);
  return (
    <SectionCard
      id="profile"
      title="Profile"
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
      <KeyValueList>
        {workspace && <KeyValue label="Workspace">{workspace.name}</KeyValue>}
        <KeyValue label="Role">
          <span className={styles.value}>
            {roleLabel(principal.role)}
            <span className={styles.quiet}>{roles[principal.role]?.help}</span>
          </span>
        </KeyValue>
      </KeyValueList>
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

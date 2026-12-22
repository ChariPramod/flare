'use client';
import { Mail } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, useAction, useApi } from '../lib/api';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { DataTable, TableTitle } from './ds/data-table';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { PageSection } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { roleLabel, roles } from './navigation';
import { ProblemBanner, When } from './sending-parts';
import styles from './settings.module.css';

type OpenInvite = {
  id: string;
  email: string;
  role: string;
  expires_at: string;
  created_at?: string;
  invited_by?: string | null;
};
type Invitation = { email: string; accept_url: string; email_sent?: boolean };

const invitable = ['developer', 'admin', 'viewer'];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function OpenInvites() {
  const query = useApi<OpenInvite[]>('team/invites');
  const [sending, setSending] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const [fresh, setFresh] = useState<Invitation>();
  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState<OpenInvite>();
  const [asking, setAsking] = useState(false);
  const resend = async ({ id }: OpenInvite) => {
    setSending(id);
    setProblem(undefined);
    try {
      setFresh(await api<Invitation>(`platform/invitations/${id}/resend`, 'POST'));
      setOpen(true);
    } catch (error) {
      setProblem(error);
    } finally {
      setSending(undefined);
      void query.refetch();
    }
  };
  if (query.error && !query.data)
    return (
      <ProblemBanner
        title="Open invitations could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <>
      {Boolean(query.data?.length || problem) && (
        <PageSection
          title="Open invitations"
          description="These people have not joined yet. A link works once, for seven days."
        >
          <ProblemBanner title="The invitation was not sent again" error={problem} />
          <DataTable
            label="Open invitations"
            noun="invitations"
            rows={query.data ?? []}
            rowId={({ id }) => id}
            rowName={({ email }) => email}
            empty="Every invitation was used or revoked."
            columns={[
              {
                id: 'email',
                header: 'Email',
                cell: ({ email }) => (
                  <TableTitle
                    title={email}
                    leading={<Mail size={16} aria-hidden="true" className={styles.leading} />}
                  />
                ),
              },
              { id: 'role', header: 'Role', width: 140, cell: ({ role }) => roleLabel(role) },
              ...(query.data?.some(({ invited_by: by }) => by)
                ? [
                    {
                      id: 'invited_by',
                      header: 'Invited by',
                      width: 180,
                      cell: ({ invited_by: by }: OpenInvite) => by ?? 'Someone who left',
                    },
                  ]
                : []),
              {
                id: 'expires_at',
                header: 'Expires',
                width: 140,
                cell: ({ expires_at }) => <When at={expires_at} />,
              },
              {
                id: 'change',
                header: 'Resend or revoke',
                kind: 'actions',
                width: 176,
                cell: (invite) => (
                  <span className={styles.pairOfButtons}>
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Resend the invitation to ${invite.email}`}
                      loading={sending === invite.id}
                      disabled={Boolean(sending) && sending !== invite.id}
                      onClick={() => void resend(invite)}
                    >
                      Resend
                    </Button>
                    <Button
                      size="xs"
                      variant="danger-outline"
                      aria-label={`Revoke the invitation to ${invite.email}`}
                      onClick={() => {
                        setRevoking(invite);
                        setAsking(true);
                      }}
                    >
                      Revoke
                    </Button>
                  </span>
                ),
              },
            ]}
          />
        </PageSection>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>{fresh && <InvitationReady again invitation={fresh} />}</DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Mail size={18} aria-hidden="true" />}
        title={`Revoke the invitation to ${revoking?.email}?`}
        description="The link in their email stops working. You can invite them again later."
        confirmLabel="Revoke invitation"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(`platform/invitations/${revoking!.id}`, 'DELETE');
          await query.refetch();
          toast.success('Invitation revoked');
        }}
      />
    </>
  );
}

export function Invite({ organization }: { organization: string }) {
  const invite = useAction<Invitation>('team/invites', 'POST', false, {
    successMessage: false,
  });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('developer');
  const [problem, setProblem] = useState('');
  if (invite.data) return <InvitationReady invitation={invite.data} />;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!emailPattern.test(email.trim()))
      return setProblem('Enter an email address, like ana@yourcompany.com.');
    invite.mutate({ email: email.trim(), role });
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title={`Invite someone to ${organization}`}
        description="They choose their own password from a private link that works once, for seven days."
        closeDisabled={invite.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Email" error={problem}>
            <Input
              type="email"
              autoComplete="off"
              placeholder="ana@yourcompany.com"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setProblem('');
              }}
            />
          </Field>
          <Field label="Role" help={roles[role]?.help}>
            <Select value={role} onValueChange={setRole}>
              {invitable.map((value) => (
                <SelectItem key={value} value={value}>
                  {roleLabel(value)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <ProblemBanner title="The invitation was not created" error={invite.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={invite.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={invite.isPending}>
          Create invitation
        </Button>
      </DialogFooter>
    </form>
  );
}

function InvitationReady({
  invitation,
  again = false,
}: {
  invitation: Invitation;
  again?: boolean;
}) {
  const { email, accept_url: link } = invitation;
  const body = `Open this link to choose your password and join our workspace:\n\n${link}\n\nThe link works once, for seven days.`;
  return (
    <>
      <DialogHeader
        title={again ? 'New link ready' : 'Invitation ready'}
        description={`${
          invitation.email_sent
            ? `We emailed the link to ${email}. You can also share it yourself.`
            : `No email was sent. Send this link to ${email} yourself.`
        }${again ? ' The earlier link no longer works.' : ''}`}
      />
      <DialogBody>
        <div className={styles.fields}>
          <div className={styles.key}>
            <code>{link}</code>
            <CopyButton value={link} label="Copy invitation" size="xs" />
          </div>
          <p className={styles.quiet}>
            Anyone who has this link can join as {email}, so send it to that person only. It is
            shown once.
          </p>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="outline"
          href={`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Join our Flare workspace')}&body=${encodeURIComponent(body)}`}
        >
          Write the email
        </Button>
        <DialogClose asChild>
          <Button variant="primary">Done</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

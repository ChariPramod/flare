'use client';
import { Mail, UserMinus, UserPlus, UsersRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, useAction, useApi, type Session } from '../lib/api';
import { Avatar } from './ds/avatar';
import { Badge } from './ds/badge';
import { Button, IconButton } from './ds/button';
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
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, PageSection } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { roleLabel, roles } from './navigation';
import { ListTable, type ListColumn } from './sending-list';
import { ProblemBanner, ReadOnly, When } from './sending-parts';
import { focusFirstField } from './first-field';
import styles from './settings.module.css';

type Member = { id: string; name: string; email: string; role: string; created_at: string };
type OpenInvite = { id: string; email: string; role: string; expires_at: string };
type Invitation = { email: string; accept_url: string; email_sent?: boolean };
type Change = { member: Member; role?: string };

const everyRole = ['owner', 'admin', 'developer', 'viewer'];
const invitable = ['developer', 'admin', 'viewer'];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function TeamSettings({ session, canManage }: { session: Session; canManage: boolean }) {
  const query = useApi<Member[]>('team');
  const [inviting, setInviting] = useState(false);
  const [change, setChange] = useState<Change>();
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const me = session.user.id;
  const owner = session.principal.role === 'owner';
  const owners = (query.data ?? []).filter(({ role }) => role === 'owner').length;
  const fixed = (member: Member) =>
    !canManage || (member.role === 'owner' && (!owner || owners < 2));

  const setRole = async (member: Member, role: string) => {
    await api(`team/${member.id}`, 'PATCH', { role });
    await query.refetch();
    toast.success(`${member.name} is now ${roleLabel(role).toLowerCase()}`);
  };
  const choose = (member: Member, role: string) => {
    if (role === member.role) return;
    if (member.id === me || role === 'owner') {
      setChange({ member, role });
      setAsking(true);
      return;
    }
    setSaving(member.id);
    setProblem(undefined);
    void setRole(member, role)
      .catch(setProblem)
      .finally(() => setSaving(undefined));
  };
  const columns: ListColumn<Member>[] = [
    {
      id: 'name',
      header: 'Person',
      sortable: true,
      read: ({ name }) => name,
      cell: (member) => (
        <TableTitle
          title={member.name}
          detail={member.email}
          leading={<Avatar name={member.name} decorative />}
          badge={member.id === me && <Badge>You</Badge>}
        />
      ),
    },
    {
      id: 'role',
      header: 'Role',
      width: 200,
      sortable: true,
      read: ({ role }) => everyRole.indexOf(role),
      cell: (member) =>
        canManage ? (
          <Select
            size="sm"
            aria-label={`Role for ${member.email}`}
            className={styles.role}
            value={member.role}
            disabled={fixed(member) || saving === member.id}
            onValueChange={(role) => choose(member, role)}
          >
            {everyRole
              .filter((role) => role !== 'owner' || owner || member.role === 'owner')
              .map((role) => (
                <SelectItem key={role} value={role}>
                  {roleLabel(role)}
                </SelectItem>
              ))}
          </Select>
        ) : (
          roleLabel(member.role)
        ),
    },
    {
      id: 'created_at',
      header: 'Joined',
      width: 140,
      sortable: true,
      firstSort: 'descending',
      read: ({ created_at }) => Date.parse(created_at),
      cell: ({ created_at }) => <When at={created_at} />,
    },
    ...(canManage
      ? [
          {
            id: 'remove',
            header: 'Remove',
            kind: 'actions' as const,
            width: 64,
            cell: (member: Member) => (
              <IconButton
                size="sm"
                label={`Remove ${member.email}`}
                disabled={fixed(member)}
                onClick={() => {
                  setChange({ member });
                  setAsking(true);
                }}
              >
                <UserMinus size={16} aria-hidden="true" />
              </IconButton>
            ),
          },
        ]
      : []),
  ];
  const self = change?.member.id === me;
  return (
    <PageBody>
      <PageHeader
        title="Team"
        description="The people who work in this workspace, and what each of them can do."
        primary={
          canManage
            ? {
                label: 'Invite member',
                icon: <UserPlus size={16} aria-hidden="true" />,
                onSelect: () => setInviting(true),
              }
            : undefined
        }
      />
      {!canManage && <ReadOnly>Only owners and admins can invite people or change roles.</ReadOnly>}
      <ProblemBanner title="The role was not changed" error={problem} />
      <ListTable
        label="Team"
        noun="people"
        lines={2}
        query={query}
        rows={query.data}
        columns={columns}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        searchLabel="Search people…"
        searchText={({ name, email, role }) => `${name} ${email} ${roleLabel(role)}`}
        empty={
          <EmptyState picture={<EmptyPicture name="contacts" />} title="Nobody here yet">
            People you invite appear here once they accept.
          </EmptyState>
        }
      />
      {canManage && <OpenInvites />}
      <Dialog open={inviting} onOpenChange={setInviting}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <Invite />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<UsersRound size={18} aria-hidden="true" />}
        title={
          change?.role
            ? change.role === 'owner'
              ? `Make ${change.member.name} an owner?`
              : 'Change your own role?'
            : self
              ? 'Leave this workspace?'
              : `Remove ${change?.member.name}?`
        }
        description={
          change?.role === 'owner'
            ? 'Owners control everything here, including who else is an owner. They can remove you.'
            : change?.role
              ? `You become ${roleLabel(change.role).toLowerCase()}: ${roles[change.role]?.help} Someone else has to change it back.`
              : `${self ? 'You lose' : `${change?.member.email} loses`} access to this workspace at once. API keys, campaigns and automations made here keep working.`
        }
        confirmLabel={change?.role ? 'Change role' : self ? 'Leave workspace' : 'Remove person'}
        confirmVariant={change?.role === 'owner' ? 'primary' : 'danger'}
        onConfirm={async () => {
          const { member, role } = change!;
          if (role) return setRole(member, role);
          await api(`team/${member.id}`, 'DELETE');
          await query.refetch();
          toast.success(`${member.name} was removed`);
        }}
      />
    </PageBody>
  );
}

function OpenInvites() {
  const query = useApi<OpenInvite[]>('team/invites');
  const [again, setAgain] = useState<OpenInvite>();
  const [open, setOpen] = useState(false);
  if (query.error)
    return (
      <ProblemBanner
        title="Open invitations could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data?.length) return null;
  return (
    <PageSection
      title="Open invitations"
      description="These people have not joined yet. A link works once, for seven days."
    >
      <DataTable
        label="Open invitations"
        noun="invitations"
        rows={query.data}
        rowId={({ id }) => id}
        rowName={({ email }) => email}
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
          {
            id: 'expires_at',
            header: 'Expires',
            width: 140,
            cell: ({ expires_at }) => <When at={expires_at} />,
          },
          {
            id: 'again',
            header: 'New link',
            kind: 'actions',
            width: 112,
            cell: (invite) => (
              <Button
                size="xs"
                variant="outline"
                aria-label={`New link for ${invite.email}`}
                onClick={() => {
                  setAgain(invite);
                  setOpen(true);
                }}
              >
                New link
              </Button>
            ),
          },
        ]}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <Invite again={again} />
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}

function Invite({ again }: { again?: OpenInvite }) {
  const invite = useAction<Invitation>('team/invites', 'POST', false, {
    successMessage: 'Invitation created',
  });
  const [email, setEmail] = useState(again?.email ?? '');
  const [role, setRole] = useState(again?.role ?? 'developer');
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
        title={again ? `New link for ${again.email}` : 'Invite a teammate'}
        description={
          again
            ? 'Use it if the first one was lost. Earlier links keep working until they expire.'
            : 'They choose their own password from a private link that works once, for seven days.'
        }
        closeDisabled={invite.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          {!again && (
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
          )}
          <Field label="Role" help={roles[role]?.help}>
            <Select value={role} onValueChange={setRole}>
              {(invitable.includes(role) ? invitable : [role, ...invitable]).map((value) => (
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
          {again ? 'Create new link' : 'Create invitation'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function InvitationReady({ invitation }: { invitation: Invitation }) {
  const { email, accept_url: link } = invitation;
  const body = `Open this link to choose your password and join our workspace:\n\n${link}\n\nThe link works once, for seven days.`;
  return (
    <>
      <DialogHeader
        title="Invitation ready"
        description={
          invitation.email_sent
            ? `We emailed the link to ${email}. You can also share it yourself.`
            : `No email was sent. Send this link to ${email} yourself.`
        }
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

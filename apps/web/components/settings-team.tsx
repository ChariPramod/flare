'use client';
import { UserMinus, UserPlus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { api, useApi, type Session } from '../lib/api';
import { Avatar } from './ds/avatar';
import { Badge } from './ds/badge';
import { IconButton } from './ds/button';
import { TableTitle } from './ds/data-table';
import { ConfirmDialog, Dialog, DialogContent } from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { focusFirstField } from './first-field';
import { roleLabel, roles } from './navigation';
import { ListTable, type ListColumn } from './sending-list';
import { ProblemBanner, ReadOnly, When } from './sending-parts';
import { Invite, OpenInvites } from './settings-invites';
import { settingsHref } from './settings/parts';
import { RoleTable } from './settings/role-table';
import styles from './settings.module.css';

type Member = {
  id: string;
  name: string;
  email: string;
  role: string;
  created_at: string;
  last_seen_at?: string | null;
};
type Change = { member: Member; role?: string };

const everyRole = ['owner', 'admin', 'developer', 'viewer'];

export function TeamSettings({ session, canManage }: { session: Session; canManage: boolean }) {
  const query = useApi<Member[]>('team');
  const [inviting, setInviting] = useState(false);
  const [change, setChange] = useState<Change>();
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const me = session.user.id;
  const organization =
    session.organizations.find(({ id }) => id === session.principal.orgId)?.name ?? 'your team';
  const seen = query.data?.some(({ last_seen_at: at }) => at !== undefined);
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
    ...(seen
      ? [
          {
            id: 'last_seen_at',
            header: 'Last seen',
            width: 140,
            sortable: true,
            firstSort: 'descending' as const,
            read: ({ last_seen_at: at }: Member) => (at ? Date.parse(at) : 0),
            cell: ({ last_seen_at: at }: Member) => (at ? <When at={at} /> : 'Never'),
          },
        ]
      : []),
    {
      id: 'changes',
      header: 'What they did',
      width: 132,
      cell: ({ id, name }) => (
        <TextLink
          variant="quiet"
          href={`${settingsHref('audit-log')}?actor_id=${id}`}
          aria-label={`Changes made by ${name}`}
        >
          See changes
        </TextLink>
      ),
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
        data-tour="team-head"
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
        tour="team-people"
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
      <SectionCard
        role="region"
        aria-label="Roles"
        title="Roles"
        description="A role counts for the whole workspace, in every environment. API keys have their own access, set on the key."
        data-tour="team-roles"
      >
        <RoleTable own={session.principal.role} />
      </SectionCard>
      <Dialog open={inviting} onOpenChange={setInviting}>
        <DialogContent onOpenAutoFocus={focusFirstField}>
          <Invite organization={organization} />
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

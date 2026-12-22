'use client';
import { useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { api } from '../../lib/api';
import { Avatar } from '../ds/avatar';
import { IconButton } from '../ds/button';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '../ds/menu';
import { toast } from '../ds/toast';
import { Tooltip } from '../ds/tooltip';
import { message } from '../sending-parts';
import styles from './conversation.module.css';
import { threadPath, type Member } from './data';
import { useTeam } from './use-team';

export function AssignMenu({
  inbox,
  thread,
  assignee,
  open,
  onOpenChange,
}: {
  inbox: string;
  thread: string;
  assignee: Member | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const { team, members } = useTeam();
  const assign = async (email: string) => {
    try {
      await api(threadPath(inbox, thread), 'PATCH', { assignee: email || null });
      await client.invalidateQueries({ queryKey: ['api'] });
    } catch (error) {
      toast.error('It was not assigned', { description: message(error) });
    }
  };
  const label = assignee ? `Assigned to ${assignee.name}` : 'Assign';
  return (
    <Menu open={open && !team.isPending} onOpenChange={onOpenChange}>
      <Tooltip label={label} shortcut="I">
        <MenuTrigger asChild>
          <IconButton label={label} size="sm" shortcut="I">
            {assignee ? (
              <Avatar name={assignee.name} size="sm" decorative />
            ) : (
              <UserPlus size={16} aria-hidden="true" />
            )}
          </IconButton>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end" className={styles.pickMenu}>
        <MenuLabel>Who takes care of it</MenuLabel>
        {team.error && !team.data ? (
          <MenuItem
            onSelect={(event) => {
              event.preventDefault();
              void team.refetch();
            }}
          >
            The team could not be loaded. Retry
          </MenuItem>
        ) : (
          <MenuRadioGroup
            value={assignee?.email ?? ''}
            onValueChange={(email) => void assign(email)}
          >
            {members.map(({ id, name, email }) => (
              <MenuRadioItem key={id} value={email}>
                {name}
              </MenuRadioItem>
            ))}
            {assignee && (
              <>
                <MenuSeparator />
                <MenuRadioItem value="">Nobody</MenuRadioItem>
              </>
            )}
          </MenuRadioGroup>
        )}
      </MenuContent>
    </Menu>
  );
}

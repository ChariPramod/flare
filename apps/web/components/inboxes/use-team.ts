import { useApi, type Session } from '../../lib/api';
import type { Member } from './data';

export function useTeam() {
  const me = useApi<Session>('session').data?.user.id;
  const team = useApi<Member[]>('team');
  const members = [...(team.data ?? [])]
    .sort(
      (one, other) =>
        Number(other.id === me) - Number(one.id === me) || one.name.localeCompare(other.name),
    )
    .map((member) => ({
      ...member,
      name: member.id === me ? `${member.name} (you)` : member.name,
    }));
  return { team, members };
}

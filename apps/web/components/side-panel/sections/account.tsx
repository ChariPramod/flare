'use client';
import { useApi, type Session } from '../../../lib/api';
import { roleLabel } from '../../navigation';
import { Mail, Settings } from 'lucide-react';
import { Avatar } from '../../ds/avatar';
import type { Tone } from '../../ds/badge';
import { Count } from '../../ds/count';
import { NavChild, NavChildren } from '../../ds/nav-row';
import { useQuiet } from './data';
import { QuerySection, Row, Rows, Section } from './parts';

type Member = { id: string; name: string; role: string };
const tones: Tone[] = ['sage', 'amber', 'blue', 'neutral'];

export function TeamSection() {
  const query = useQuiet<Member[]>('team');
  const role = useApi<Session>('session').data?.principal.role;
  const manager = role === 'owner' || role === 'admin';
  const waiting = useQuiet<unknown[]>(manager ? 'team/invites' : undefined).data?.length ?? 0;
  return (
    <QuerySection
      query={query}
      label="Members"
      empty="No members yet"
      isEmpty={(rows) => !rows.length}
      note={(rows) => rows.length}
    >
      {(rows) => (
        <Rows>
          {rows.slice(0, 5).map((member, index) => (
            <Row
              key={member.id}
              leading={<Avatar name={member.name} tone={tones[index % tones.length]} decorative />}
              title={member.name}
              detail={roleLabel(member.role)}
            />
          ))}
          {waiting > 0 && (
            <Row
              title={waiting === 1 ? 'Invitation pending' : 'Invitations pending'}
              leading={<Mail />}
              trailing={<Count value={waiting} variant="soft" />}
            />
          )}
        </Rows>
      )}
    </QuerySection>
  );
}

const parts = [
  ['profile', 'Profile', 'Profile'],
  ['security', 'Security', 'Security'],
  ['sessions', 'Devices', 'Where you are signed in'],
  ['sending', 'Sending', 'Delivery mode'],
  ['audit-log', 'Audit log', 'Recent audit activity'],
] as const;

function show(id: string, heading: string) {
  const target =
    document.getElementById(id) ??
    [...document.querySelectorAll('#main-content h2')].find(
      (item) => item.textContent?.trim() === heading,
    );
  if (!(target instanceof HTMLElement)) return;
  target.style.scrollMarginTop = '28px';
  target.scrollIntoView({
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start',
  });
}

export const SettingsSection = () => (
  <Section label="Sections">
    <Rows>
      <Row leading={<Settings />} title="On this page" />
    </Rows>
    <NavChildren label="Settings sections">
      {parts.map(([id, label, heading]) => (
        <NavChild
          key={id}
          href={`#${id}`}
          onClick={(event) => {
            event.preventDefault();
            show(id, heading);
          }}
        >
          {label}
        </NavChild>
      ))}
    </NavChildren>
  </Section>
);

'use client';
import { useApi, type Session } from '../../../lib/api';
import { roleLabel } from '../../navigation';
import { useQuiet } from './data';
import { QuerySection, Row, Rows, Section } from './parts';
import styles from './sections.module.css';

type Member = { id: string; name: string; role: string };
const tones = ['sage', 'amber', 'blue', undefined];
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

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
              leading={
                <span className={styles.avatar} data-tone={tones[index % 4]} aria-hidden="true">
                  {initials(member.name)}
                </span>
              }
              title={member.name}
              detail={roleLabel(member.role)}
            />
          ))}
          {waiting > 0 && (
            <Row
              title={waiting === 1 ? 'Invitation pending' : 'Invitations pending'}
              trailing={<span className={styles.soft}>{waiting}</span>}
            />
          )}
        </Rows>
      )}
    </QuerySection>
  );
}

const parts = [
  ['profile', 'Profile', 'Profile'],
  ['security', 'Security', 'Two-factor authentication'],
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
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export const SettingsSection = () => (
  <Section label="Sections">
    <ul className={styles.children}>
      {parts.map(([id, label, heading]) => (
        <li key={id}>
          <a
            className={styles.row}
            href={`#${id}`}
            onClick={(event) => {
              event.preventDefault();
              show(id, heading);
            }}
          >
            {label}
          </a>
        </li>
      ))}
    </ul>
  </Section>
);

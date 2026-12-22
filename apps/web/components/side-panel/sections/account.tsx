'use client';
import { useApi, type Session } from '../../../lib/api';
import { roleLabel } from '../../navigation';
import { AtSign, Mail, ScrollText, Send } from 'lucide-react';
import { Avatar } from '../../ds/avatar';
import type { Tone } from '../../ds/badge';
import { Count } from '../../ds/count';
import { daysText } from '../../settings/retention';
import type { EnvironmentSettings } from '../../settings/use-settings';
import { useQuiet } from './data';
import { QuerySection, Row, Rows } from './parts';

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

const modeWords = { live: 'Live', capture: 'Captured', redirect: 'Redirected' };

export function SettingsSection() {
  const query = useQuiet<EnvironmentSettings>('platform/settings');
  return (
    <QuerySection query={query} label="Set now" empty="Nothing is set yet" isEmpty={() => false}>
      {(settings) => (
        <Rows>
          <Row
            leading={<Send />}
            title="Delivery"
            detail={modeWords[settings.delivery_mode]}
            href="/settings/sending"
          />
          {settings.default_from !== undefined && (
            <Row
              leading={<AtSign />}
              title="Default sender"
              detail={settings.default_from ?? 'None'}
              href="/settings/sending#default-sender"
            />
          )}
          <Row
            leading={<Mail />}
            title="Email content"
            detail={
              !settings.store_content
                ? 'Not kept'
                : settings.content_retention_days === null
                  ? 'Kept'
                  : `Kept ${daysText(settings.content_retention_days)}`
            }
            href="/settings/privacy"
          />
          {settings.log_bodies !== undefined && (
            <Row
              leading={<ScrollText />}
              title="Request logs"
              detail={`${settings.log_bodies ? 'With bodies' : 'Without bodies'}, ${daysText(
                settings.log_retention_days ?? settings.api.log_retention_days,
              )}`}
              href="/settings/privacy#request-logs"
            />
          )}
        </Rows>
      )}
    </QuerySection>
  );
}

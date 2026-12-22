'use client';
import { SearchX } from 'lucide-react';
import type { Session } from '../lib/api';
import { Button } from './ds/button';
import { EmptyState } from './ds/empty-state';
import { PageBody } from './ds/page-layout';
import { AccountPart } from './settings/account';
import { AsCodePart } from './settings/as-code';
import { ConnectPart } from './settings/connect';
import { ConsolePart } from './settings/console/console';
import { settingsPart } from './settings/parts';
import { PrivacyPart } from './settings/privacy';
import { SendingPart } from './settings/sending';
import { SettingsShell } from './settings/settings-shell';
import { WorkspacePart } from './settings/workspace';
import { AuditLog } from './settings-audit-log';
import { EnvironmentSettings } from './settings-environments';
import { ApiKeys } from './settings-keys';
import { Security } from './settings-security';
import { Sessions } from './settings-sessions';
import { TeamSettings } from './settings-team';

export function SettingsPages({
  section,
  id,
  session,
}: {
  section: string;
  id?: string;
  session: Session;
}) {
  const { role } = session.principal;
  const manager = role === 'owner' || role === 'admin';
  if (section === 'api-keys')
    return <ApiKeys session={session} canManage={role !== 'viewer'} canPublish={manager} />;
  if (section === 'environments') return <EnvironmentSettings session={session} />;
  if (section === 'team') return <TeamSettings session={session} canManage={manager} />;
  const part = settingsPart(id);
  if (!part)
    return (
      <PageBody>
        <EmptyState
          icon={<SearchX />}
          headingLevel={1}
          title="This part of the settings does not exist"
          action={
            <Button href="/settings" variant="outline">
              Open the settings
            </Button>
          }
        >
          Check the address, or choose a part in the settings.
        </EmptyState>
      </PageBody>
    );
  return (
    <SettingsShell part={part}>
      <Part id={part.id} session={session} />
    </SettingsShell>
  );
}

function Part({ id, session }: { id: string; session: Session }) {
  switch (id) {
    case 'security':
      return (
        <>
          <Security email={session.user.email} twoFactor={session.user.mfa_enabled} />
          <Sessions />
        </>
      );
    case 'workspace':
      return <WorkspacePart session={session} />;
    case 'sending':
      return <SendingPart session={session} />;
    case 'privacy':
      return <PrivacyPart session={session} />;
    case 'api':
      return <ConnectPart session={session} />;
    case 'console':
      return <ConsolePart session={session} />;
    case 'code':
      return <AsCodePart session={session} />;
    case 'audit-log':
      return <AuditLog session={session} />;
    default:
      return <AccountPart session={session} />;
  }
}

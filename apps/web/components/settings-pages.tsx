'use client';
import type { Session } from '../lib/api';
import { AccountSettings } from './settings-account';
import { EnvironmentSettings } from './settings-environments';
import { ApiKeys } from './settings-keys';
import { TeamSettings } from './settings-team';

export function SettingsPages({ section, session }: { section: string; session: Session }) {
  const { role } = session.principal;
  const manager = role === 'owner' || role === 'admin';
  if (section === 'api-keys')
    return <ApiKeys session={session} canManage={role !== 'viewer'} canPublish={manager} />;
  if (section === 'environments') return <EnvironmentSettings session={session} />;
  if (section === 'team') return <TeamSettings session={session} canManage={manager} />;
  return <AccountSettings session={session} />;
}

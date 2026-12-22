'use client';

import type { ReactNode } from 'react';
import { Compass, LogOut, Moon, Settings, ShieldCheck, Sun, UsersRound } from 'lucide-react';
import type { Session } from '../../lib/api';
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
import { useTheme } from '../theme-provider';
import { startTour } from '../tour/start';
import styles from './account-menu.module.css';

export type AccountActions = {
  session: Session;
  switching: boolean;
  changeOrganization: (id: string) => void;
  open: (href: string) => void;
  signOut: () => void;
};

export function AccountMenu({
  session,
  switching,
  changeOrganization,
  open,
  signOut,
  side,
  align,
  children,
}: AccountActions & {
  side: 'top' | 'bottom' | 'right';
  align: 'start' | 'end';
  children: ReactNode;
}) {
  const { theme, toggleTheme } = useTheme();
  const ThemeIcon = theme === 'light' ? Moon : Sun;
  return (
    <Menu>
      <MenuTrigger asChild>{children}</MenuTrigger>
      <MenuContent side={side} align={align} className={styles.menu}>
        <div className={styles.person}>
          <strong>{session.user.name}</strong>
          <span>{session.user.email}</span>
        </div>
        <MenuSeparator />
        <MenuLabel aria-hidden="true">Organizations</MenuLabel>
        <MenuRadioGroup
          aria-label="Organization"
          value={session.principal.orgId}
          onValueChange={changeOrganization}
        >
          {session.organizations.map((organization) => (
            <MenuRadioItem
              key={organization.id}
              value={organization.id}
              disabled={switching}
              icon={<span className={styles.tile}>{organization.name.charAt(0)}</span>}
            >
              {organization.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem icon={<UsersRound strokeWidth={1.6} />} onSelect={() => open('/team')}>
          Team
        </MenuItem>
        <MenuItem icon={<Settings strokeWidth={1.6} />} onSelect={() => open('/settings')}>
          Settings
        </MenuItem>
        <MenuItem icon={<ThemeIcon strokeWidth={1.6} />} onSelect={toggleTheme}>
          {theme === 'light' ? 'Dark theme' : 'Light theme'}
        </MenuItem>
        <MenuItem icon={<Compass strokeWidth={1.6} />} onSelect={() => startTour()}>
          Take the tour
        </MenuItem>
        {session.user.staff && (
          <MenuItem icon={<ShieldCheck strokeWidth={1.6} />} onSelect={() => open('/operator')}>
            Platform console
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem icon={<LogOut strokeWidth={1.6} />} onSelect={signOut}>
          Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

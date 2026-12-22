'use client';

import type { ReactNode } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, LogOut, Moon, Settings, ShieldCheck, Sun, UsersRound } from 'lucide-react';
import type { Session } from '../../lib/api';
import { useTheme } from '../theme-provider';
import styles from './account-menu.module.css';

export type AccountActions = {
  session: Session;
  switching: boolean;
  operator: boolean;
  changeOrganization: (id: string) => void;
  open: (href: string) => void;
  signOut: () => void;
};

export function initials(name: string) {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? words[0]!.charAt(0) + words.at(-1)!.charAt(0) : name.trim();
  return letters.slice(0, 2).toUpperCase();
}

export function AccountMenu({
  session,
  switching,
  operator,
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
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className={styles.menu}
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={12}
        >
          <div className={styles.person}>
            <strong>{session.user.name}</strong>
            <span>{session.user.email}</span>
          </div>
          <Menu.Separator className={styles.separator} />
          <div className={styles.label} aria-hidden="true">
            Organization
          </div>
          <Menu.RadioGroup
            aria-label="Organization"
            value={session.principal.orgId}
            onValueChange={changeOrganization}
          >
            {session.organizations.map((organization) => (
              <Menu.RadioItem
                key={organization.id}
                value={organization.id}
                disabled={switching}
                className={styles.item}
              >
                <span className={styles.tile} aria-hidden="true">
                  {organization.name.charAt(0).toUpperCase()}
                </span>
                <span className={styles.name}>{organization.name}</span>
                <Menu.ItemIndicator className={styles.check}>
                  <Check size={16} strokeWidth={1.6} aria-hidden="true" />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          <Menu.Separator className={styles.separator} />
          <Menu.Item className={styles.item} onSelect={() => open('/team')}>
            <UsersRound size={16} strokeWidth={1.6} aria-hidden="true" />
            Team
          </Menu.Item>
          <Menu.Item className={styles.item} onSelect={() => open('/settings')}>
            <Settings size={16} strokeWidth={1.6} aria-hidden="true" />
            Settings
          </Menu.Item>
          <Menu.Item className={styles.item} onSelect={toggleTheme}>
            <ThemeIcon size={16} strokeWidth={1.6} aria-hidden="true" />
            {theme === 'light' ? 'Dark theme' : 'Light theme'}
          </Menu.Item>
          {operator && (
            <Menu.Item className={styles.item} onSelect={() => open('/operator')}>
              <ShieldCheck size={16} strokeWidth={1.6} aria-hidden="true" />
              Platform console
            </Menu.Item>
          )}
          <Menu.Separator className={styles.separator} />
          <Menu.Item className={styles.item} onSelect={signOut}>
            <LogOut size={16} strokeWidth={1.6} aria-hidden="true" />
            Sign out
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

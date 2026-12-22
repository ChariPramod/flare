'use client';

import { ChevronLeft, Ellipsis } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { Breadcrumb, type Crumb } from './breadcrumb';
import { Button, IconButton } from './button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './menu';
import { foldActions } from './page-actions';
import styles from './page-header.module.css';
import popup from './popup.module.css';

export type PageAction = {
  label: string;
  icon?: ReactNode;
  href?: string;
  onSelect?: () => void;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  loading?: boolean;
};

function ActionButton({ action, primary = false }: { action: PageAction; primary?: boolean }) {
  const { label, icon, href, onSelect, shortcut, danger, disabled, loading } = action;
  return (
    <Button
      variant={primary ? 'primary' : danger ? 'danger-outline' : 'outline'}
      leading={icon}
      href={href}
      shortcut={shortcut}
      disabled={disabled}
      loading={loading}
      onClick={onSelect}
    >
      {label}
    </Button>
  );
}

function ActionItem({ action }: { action: PageAction }) {
  const { label, icon, href, onSelect, shortcut, danger, disabled, loading } = action;
  const shared = {
    disabled: disabled || loading,
    tone: danger ? ('danger' as const) : ('neutral' as const),
    onSelect,
  };
  if (href === undefined) {
    return (
      <MenuItem {...shared} icon={icon} shortcut={shortcut}>
        {label}
      </MenuItem>
    );
  }
  return (
    <MenuItem {...shared} asChild>
      <Link href={href}>
        {icon && <span className={popup.icon}>{icon}</span>}
        <span className={popup.text}>{label}</span>
      </Link>
    </MenuItem>
  );
}

function Actions({ actions, room, fits }: { actions: PageAction[]; room: number; fits: string }) {
  const { shown, folded } = foldActions(actions, room);
  const safe = folded.filter((action) => !action.danger);
  const danger = folded.filter((action) => action.danger);
  return (
    <div className={styles.set} data-fits={fits}>
      {shown.map((action) => (
        <ActionButton key={action.label} action={action} />
      ))}
      {folded.length > 0 && (
        <Menu>
          <MenuTrigger asChild>
            <IconButton label="More actions" variant="outline" className={styles.more}>
              <Ellipsis aria-hidden="true" />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end" className={styles.menu}>
            {safe.map((action) => (
              <ActionItem key={action.label} action={action} />
            ))}
            {safe.length > 0 && danger.length > 0 && <MenuSeparator />}
            {danger.map((action) => (
              <ActionItem key={action.label} action={action} />
            ))}
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

export type PageHeaderProps = Omit<ComponentProps<'header'>, 'title' | 'children'> & {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  breadcrumb?: Crumb[];
  back?: { label: string; href: string };
  primary?: PageAction;
  actions?: PageAction[];
  controls?: ReactNode;
  tabs?: ReactNode;
  headingLevel?: 1 | 2 | 3;
};

export function PageHeader({
  title,
  description,
  status,
  breadcrumb,
  back,
  primary,
  actions = [],
  controls,
  tabs,
  headingLevel = 1,
  className = '',
  ...rest
}: PageHeaderProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <header {...rest} data-slot="page-header" className={`${styles.root} ${className}`}>
      {breadcrumb && <Breadcrumb items={breadcrumb} className={styles.trail} />}
      {back && (
        <Link href={back.href} data-slot="page-back" className={styles.back}>
          <ChevronLeft size={14} aria-hidden="true" />
          {back.label}
        </Link>
      )}
      <div className={styles.row} data-controls={controls ? '' : undefined}>
        <div className={styles.words}>
          <div className={styles.name}>
            <Heading data-slot="page-title" className={styles.title}>
              {title}
            </Heading>
            {status && (
              <span data-slot="page-status" className={styles.status}>
                {status}
              </span>
            )}
          </div>
          {description && (
            <div data-slot="page-description" className={styles.description}>
              {description}
            </div>
          )}
        </div>
        {(primary || controls || actions.length > 0) && (
          <div data-slot="page-actions" className={styles.actions}>
            {controls && (
              <div data-slot="page-controls" className={styles.controls}>
                {controls}
              </div>
            )}
            {actions.length > 0 && (
              <>
                <Actions actions={actions} room={2} fits="wide" />
                <Actions actions={actions} room={primary ? 1 : 2} fits="narrow" />
              </>
            )}
            {primary && (
              <span className={styles.primary}>
                <ActionButton action={primary} primary />
              </span>
            )}
          </div>
        )}
      </div>
      {tabs && (
        <div data-slot="page-tabs" className={styles.tabs}>
          {tabs}
        </div>
      )}
    </header>
  );
}

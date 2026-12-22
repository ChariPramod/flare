'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { ChevronsUpDown, PanelLeft, Plus, Search } from 'lucide-react';
import {
  developerGroups,
  landingPage,
  menuGroups,
  pageId,
  roleLabel,
  savedGroup,
  saveGroup,
  type NavigationItem,
  type RailGroup,
  type WorkspaceView,
} from '../navigation';
import { AccountMenu, initials, type AccountActions } from './account-menu';
import { useNavCounts, type NavCount } from './counts';
import { PageSection } from './page-section';
import styles from './side-panel.module.css';

const views = [
  ['campaigns', 'Campaigns'],
  ['developer', 'Developer'],
] as const;
const mainActions = {
  campaigns: ['New campaign', '/broadcasts?create=1'],
  developer: ['Create API key', '/api-keys?create=1'],
} as const;

type SidePanelProps = {
  view: WorkspaceView;
  section: string;
  id?: string;
  writable: boolean;
  account: AccountActions;
  collapsed?: boolean;
  onToggle?: () => void;
  onSwitchView: (view: WorkspaceView) => void;
  onChangeEnvironment: (id: string) => void;
  onSearch?: (trigger: HTMLElement) => void;
  mainAction?: Ref<HTMLAnchorElement>;
  close?: ReactNode;
  publish?: ReactNode;
};

export function SidePanel({
  view,
  section,
  id,
  writable,
  account,
  collapsed = false,
  onToggle,
  onSwitchView,
  onChangeEnvironment,
  onSearch,
  mainAction,
  close,
  publish,
}: SidePanelProps) {
  const { session, switching } = account;
  const counts = useNavCounts();
  const organization = session.organizations.find((value) => value.id === session.principal.orgId);
  const environment = organization?.environments.find(
    (value) => value.id === session.principal.environmentId,
  );
  const developer = view === 'developer';
  const current = pageId(section);
  const groups = developerGroups();
  const [picked, setPicked] = useState<{ section: string; group: string }>();
  const open = picked?.section === section ? picked.group : savedGroup(session.user.id, section);
  const group = groups.find((value) => value.name === open) ?? groups[0]!;
  const scroller = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const [actionLabel, actionHref] = mainActions[view];

  useEffect(() => {
    if (developer) saveGroup(session.user.id, section, group.name);
  }, [developer, session.user.id, section, group.name]);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggle.current?.focus();
  }, [collapsed]);
  useEffect(() => {
    const container = scroller.current;
    const active = container?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!container || !active || !container.clientHeight) return;
    const viewport = container.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < viewport.top + 12) container.scrollTop += row.top - viewport.top - 12;
    else if (row.bottom > viewport.bottom - 12)
      container.scrollTop += row.bottom - viewport.bottom + 12;
  }, [section, collapsed, view, group.name]);

  const pick = (name: string) => {
    setPicked({ section, group: name });
    saveGroup(session.user.id, section, name);
  };
  const home = (withName: boolean) => (
    <Link href={`/${landingPage(view)}`} className={styles.brand} aria-label="Flare home">
      <span className={styles.mark} aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 32 32" fill="currentColor">
          <path d="M16 3C17 11.5 20.5 15 29 16C20.5 17 17 20.5 16 29C15 20.5 11.5 17 3 16C11.5 15 15 11.5 16 3Z" />
        </svg>
      </span>
      {withName && <span className={styles.wordmark}>Flare</span>}
    </Link>
  );
  const environmentSwitch = (
    <span className={styles.environment} title={environment?.name}>
      <i
        className={styles.dot}
        data-tone={session.principal.production ? 'sage' : 'amber'}
        aria-hidden="true"
      />
      <span className={styles.environmentName} aria-hidden="true">
        {environment?.name ?? 'Unavailable'}
      </span>
      <ChevronsUpDown size={14} strokeWidth={1.6} aria-hidden="true" />
      <select
        aria-label="Environment"
        disabled={switching}
        value={environment?.id}
        onChange={(event) => onChangeEnvironment(event.target.value)}
      >
        {organization?.environments.map((value) => (
          <option key={value.id} value={value.id}>
            {value.name}
          </option>
        ))}
      </select>
    </span>
  );
  const search = onSearch && (
    <button
      type="button"
      className={styles.ghost}
      aria-label="Find a page"
      aria-haspopup="dialog"
      onClick={(event) => onSearch(event.currentTarget)}
    >
      <Search size={18} strokeWidth={1.6} aria-hidden="true" />
    </button>
  );
  const collapse = onToggle && (
    <button
      ref={toggle}
      type="button"
      className={collapsed ? styles.ghost : styles.raised}
      aria-label="Toggle sidebar"
      aria-controls="workspace-navigation"
      aria-expanded={!collapsed}
      onClick={() => {
        toggled.current = true;
        onToggle();
      }}
    >
      <PanelLeft size={18} strokeWidth={1.6} aria-hidden="true" />
    </button>
  );
  const action = writable && (
    <Hint label={actionLabel} shown={collapsed}>
      <Link
        ref={mainAction}
        href={actionHref}
        className={styles.action}
        aria-label={actionLabel}
        aria-keyshortcuts="C"
      >
        <Plus size={18} strokeWidth={1.6} aria-hidden="true" />
        <span>{actionLabel}</span>
        <kbd aria-hidden="true">C</kbd>
      </Link>
    </Hint>
  );
  const rows = (items: NavigationItem[]) =>
    items.map((item) => (
      <NavRow
        key={item[0]}
        item={item}
        count={counts[item[0]]}
        current={current === item[0]}
        collapsed={collapsed}
      />
    ));
  const person = (
    <AccountMenu
      {...account}
      side={collapsed ? 'right' : 'top'}
      align={collapsed ? 'end' : 'start'}
    >
      <button
        type="button"
        className={styles.person}
        aria-label={`${session.user.name}, ${roleLabel(session.principal.role)}, ${organization?.name ?? ''}`}
      >
        <span className={styles.avatar} aria-hidden="true">
          {initials(session.user.name)}
        </span>
        <span className={styles.identity}>
          <strong>{session.user.name}</strong>
          <span>
            {roleLabel(session.principal.role)} · {organization?.name ?? 'Unavailable'}
          </span>
        </span>
        <ChevronsUpDown size={18} strokeWidth={1.6} aria-hidden="true" />
      </button>
    </AccountMenu>
  );

  if (collapsed)
    return (
      <div className={styles.panel} data-collapsed data-view={view}>
        {home(false)}
        {collapse}
        {action}
        <div className={styles.body} ref={scroller}>
          <nav aria-label="Workspace pages">
            {developer
              ? groups.map((value) => (
                  <div key={value.name} className={styles.railGroup}>
                    <GroupButton group={value} open={value === group} hint onPick={pick} />
                    {value === group && <div className={styles.tray}>{rows(value.items)}</div>}
                  </div>
                ))
              : menuGroups(view).map((value) => (
                  <div key={value.name} className={styles.group}>
                    {rows(value.items)}
                  </div>
                ))}
          </nav>
        </div>
        {environmentSwitch}
        {person}
      </div>
    );
  return (
    <div className={styles.panel} data-view={view}>
      {developer && (
        <div className={styles.rail}>
          {home(false)}
          <div role="group" aria-label="Page groups" className={styles.railGroups}>
            {groups.map((value) => (
              <GroupButton
                key={value.name}
                group={value}
                open={value === group}
                hint={!close}
                onPick={pick}
              />
            ))}
          </div>
          {search}
        </div>
      )}
      <div className={styles.column}>
        <div className={styles.header}>
          {developer ? <span className={styles.wordmark}>Flare</span> : home(true)}
          {environmentSwitch}
          {!developer && search}
          {collapse}
          {close}
        </div>
        <div className={styles.views} role="group" aria-label="Dashboard view">
          {views.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              onClick={() => onSwitchView(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {action}
        {publish}
        <div className={styles.body} ref={scroller}>
          <nav aria-label="Workspace pages">
            {developer ? (
              <LabelledGroup name={group.name}>{rows(group.items)}</LabelledGroup>
            ) : (
              menuGroups(view).map((value, index) =>
                index ? (
                  <LabelledGroup key={value.name} name={value.name}>
                    {rows(value.items)}
                  </LabelledGroup>
                ) : (
                  <div key={value.name} className={styles.group}>
                    {rows(value.items)}
                  </div>
                ),
              )
            )}
          </nav>
          <div className={styles.section}>
            <PageSection view={view} section={section} id={id} writable={writable} />
          </div>
        </div>
        <div className={styles.footer}>{person}</div>
      </div>
    </div>
  );
}

function Hint({ label, shown, children }: { label: string; shown: boolean; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      {shown && (
        <Tooltip.Portal>
          <Tooltip.Content className={styles.tooltip} side="right" sideOffset={16}>
            {label}
          </Tooltip.Content>
        </Tooltip.Portal>
      )}
    </Tooltip.Root>
  );
}

function LabelledGroup({ name, children }: { name: string; children: ReactNode }) {
  const label = useId();
  return (
    <div role="group" aria-labelledby={label} className={styles.group}>
      <div id={label} className={styles.label}>
        {name}
      </div>
      {children}
    </div>
  );
}

function GroupButton({
  group,
  open,
  hint,
  onPick,
}: {
  group: RailGroup;
  open: boolean;
  hint: boolean;
  onPick: (name: string) => void;
}) {
  return (
    <Hint label={group.label} shown={hint}>
      <button
        type="button"
        className={styles.railButton}
        aria-label={group.label}
        aria-pressed={open}
        onClick={() => onPick(group.name)}
      >
        <group.Icon size={18} strokeWidth={1.6} aria-hidden="true" />
      </button>
    </Hint>
  );
}

function NavRow({
  item: [href, label, Icon],
  count,
  current,
  collapsed,
}: {
  item: NavigationItem;
  count?: NavCount;
  current: boolean;
  collapsed: boolean;
}) {
  const description = useId();
  return (
    <Hint label={label} shown={collapsed}>
      <Link
        href={`/${href}`}
        className={styles.row}
        aria-label={label}
        aria-current={current ? 'page' : undefined}
        aria-describedby={count ? description : undefined}
      >
        <Icon size={18} strokeWidth={1.6} aria-hidden="true" />
        <span className={styles.rowLabel}>{label}</span>
        {count && (
          <span className={styles.trailing}>
            {count.dot && <i className={styles.dot} data-tone={count.dot} aria-hidden="true" />}
            <span className={styles.count} data-style={count.style ?? 'plain'} aria-hidden="true">
              {count.text}
            </span>
            <span id={description} className="visually-hidden">
              {count.label}
            </span>
          </span>
        )}
      </Link>
    </Hint>
  );
}

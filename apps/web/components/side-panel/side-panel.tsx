'use client';

import Link from 'next/link';
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { PanelLeft, Plus, Search } from 'lucide-react';
import type { SendingPolicy } from '../../lib/campaign-home';
import { AnnouncementCard } from '../ds/announcement-card';
import { Avatar } from '../ds/avatar';
import { Button, IconButton } from '../ds/button';
import { EnvironmentChip } from '../ds/environment-chip';
import { NavGroup, NavRow, tipWhen } from '../ds/nav-row';
import { PersonCard, type Quota } from '../ds/person-card';
import { ProgressRing } from '../ds/progress-ring';
import { RailTile } from '../ds/rail-tile';
import { ScrollBody } from '../ds/scroll-body';
import { SearchField } from '../ds/search-field';
import { Tooltip } from '../ds/tooltip';
import {
  developerGroups,
  landingPage,
  menuGroups,
  pageId,
  roleLabel,
  savedGroup,
  saveGroup,
  type NavigationItem,
  type WorkspaceView,
} from '../navigation';
import { AccountMenu, type AccountActions } from './account-menu';
import { usePhase } from './collapsed';
import { useNavCounts } from './counts';
import { PageSection } from './page-section';
import { useQuiet } from './sections/data';
import { useSetup } from './use-setup';
import { ViewSwitch } from './view-switch';
import styles from './side-panel.module.css';

const mainActions = {
  campaigns: ['New campaign', '/broadcasts?create=1'],
  developer: ['Create API key', '/api-keys?create=1'],
} as const;
const actionShortcut = 'C';

export type SidePanelProps = {
  view: WorkspaceView;
  section: string;
  id?: string;
  writable: boolean;
  account: AccountActions;
  name?: string;
  collapsed?: boolean;
  onToggle?: () => void;
  onSwitchView: (view: WorkspaceView) => void;
  onChangeEnvironment: (id: string) => void;
  onSearch?: (trigger: HTMLElement | null) => void;
  searchShortcut?: string;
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
  name = 'panel',
  collapsed = false,
  onToggle,
  onSwitchView,
  onChangeEnvironment,
  onSearch,
  searchShortcut,
  mainAction,
  close,
  publish,
}: SidePanelProps) {
  const { session, switching } = account;
  const { user, principal } = session;
  const developer = view === 'developer';
  const drawer = Boolean(close);
  const counts = useNavCounts(view);
  const quota = useQuota();
  const { setup, dismissed, dismiss } = useSetup(session, writable);
  const phase = usePhase(collapsed);
  const whole = !collapsed || phase === 'closing';
  const current = pageId(section);
  const organization = session.organizations.find((value) => value.id === principal.orgId);
  const groups = developerGroups();
  const [picked, setPicked] = useState<{ section: string; group: string }>();
  const open = picked?.section === section ? picked.group : savedGroup(user.id, section);
  const group = groups.find((value) => value.name === open) ?? groups[0]!;
  const scroller = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const [actionLabel, actionHref] = mainActions[view];

  useEffect(() => {
    if (developer) saveGroup(user.id, section, group.name);
  }, [developer, user.id, section, group.name]);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggle.current?.focus();
  }, [collapsed]);
  useEffect(() => {
    const viewport = scroller.current;
    const row = viewport?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    if (!viewport?.clientHeight || !row) return;
    const box = viewport.getBoundingClientRect();
    if (row.top < box.top) viewport.scrollTop += row.top - box.top - 16;
    else if (row.bottom > box.bottom) viewport.scrollTop += row.bottom - box.bottom + 16;
  }, [section, collapsed, view, group.name]);

  const pick = (next: string) => {
    setPicked({ section, group: next });
    saveGroup(user.id, section, next);
  };
  const rows = (items: NavigationItem[]) =>
    items.map(([page, label, icon]) => (
      <NavRow
        key={page}
        href={`/${page}`}
        icon={icon}
        label={label}
        count={counts[page]}
        current={current === page}
        collapsed={collapsed}
        highlight={`${name}-row`}
      />
    ));
  const brand = (withName: boolean) => (
    <Link href={`/${landingPage(view)}`} className={styles.brand} aria-label="Flare home">
      <span className={styles.mark} aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 32 32" fill="currentColor">
          <path d="M16 3C17 11.5 20.5 15 29 16C20.5 17 17 20.5 16 29C15 20.5 11.5 17 3 16C11.5 15 15 11.5 16 3Z" />
        </svg>
      </span>
      {withName && (
        <span data-fades className={styles.wordmark}>
          Flare
        </span>
      )}
    </Link>
  );
  const environment = (size: 'full' | 'short' | 'dot', still = false) => (
    <EnvironmentChip
      options={organization?.environments ?? []}
      value={principal.environmentId}
      production={principal.production}
      size={size}
      still={still}
      disabled={switching}
      onValueChange={onChangeEnvironment}
    />
  );
  const toggleButton = (live: boolean) =>
    onToggle && (
      <Tooltip label="Expand the panel" side="right">
        <IconButton
          {...tipWhen(collapsed)}
          ref={live ? toggle : undefined}
          label="Toggle sidebar"
          size="sm"
          aria-controls="workspace-navigation"
          aria-expanded={!collapsed}
          className={styles.toggle}
          onClick={() => {
            toggled.current = true;
            onToggle();
          }}
        >
          <PanelLeft size={16} strokeWidth={1.6} aria-hidden="true" />
        </IconButton>
      </Tooltip>
    );
  const link = {
    ref: mainAction as Ref<HTMLButtonElement>,
    href: actionHref,
    shortcut: actionShortcut,
  };
  const plus = <Plus size={16} strokeWidth={1.8} aria-hidden="true" />;
  const setupShown = setup !== null && !dismissed;
  const ring = setupShown && (
    <Tooltip label={`Setup: ${setup.done} of ${setup.total} done`} side="right">
      <Link
        href={setup.next.href}
        className={styles.ring}
        aria-label={`${setup.next.action}, setup ${setup.done} of ${setup.total} done`}
      >
        <span aria-hidden="true">
          <ProgressRing instant label="Setup" value={(setup.done / setup.total) * 100} />
        </span>
      </Link>
    </Tooltip>
  );
  const person = {
    name: user.name,
    role: roleLabel(principal.role),
    organization: organization?.name ?? 'Unavailable',
  };
  const personLabel = `${person.name}, ${person.role}, ${organization?.name ?? ''}`;

  return (
    <div
      className={styles.panel}
      data-view={view}
      data-place={drawer ? 'drawer' : 'side'}
      data-collapsed={collapsed || undefined}
      data-phase={phase}
    >
      {developer && (
        <div className={styles.ground}>
          <div data-theme="dark" className={styles.rail}>
            <div className={styles.railHead}>{brand(false)}</div>
            <div className={styles.extras}>
              <div>
                {collapsed && (
                  <>
                    {toggleButton(true)}
                    {writable && (
                      <Tooltip label={actionLabel} shortcut={actionShortcut} side="right">
                        <IconButton {...link} label={actionLabel} variant="primary" size="lg">
                          {plus}
                        </IconButton>
                      </Tooltip>
                    )}
                  </>
                )}
              </div>
            </div>
            <div role="group" aria-label="Page groups" className={styles.tiles}>
              {groups.map((value) => (
                <Fragment key={value.name}>
                  <RailTile
                    icon={value.Icon}
                    label={value.label}
                    open={value === group}
                    hint={!drawer}
                    highlight={`${name}-group`}
                    onClick={() => pick(value.name)}
                  />
                  {collapsed && value === group && (
                    <nav aria-label="Workspace pages" className={styles.tray}>
                      <div>{rows(value.items)}</div>
                    </nav>
                  )}
                </Fragment>
              ))}
            </div>
            <div className={styles.railFoot}>
              {collapsed && environment('dot')}
              {collapsed && ring}
              {onSearch && (
                <Tooltip label="Search" shortcut={searchShortcut} side="right">
                  <IconButton
                    {...tipWhen(!drawer)}
                    label={collapsed ? 'Find a page' : 'Open search'}
                    aria-haspopup="dialog"
                    onClick={(event) => onSearch(event.currentTarget)}
                  >
                    <Search size={18} strokeWidth={1.6} aria-hidden="true" />
                  </IconButton>
                </Tooltip>
              )}
              <AccountMenu {...account} side={drawer ? 'top' : 'right'} align="end">
                <button
                  type="button"
                  className={styles.face}
                  aria-label={collapsed ? personLabel : 'Your account'}
                >
                  <Avatar name={user.name} tone="sage" decorative />
                </button>
              </AccountMenu>
            </div>
          </div>
        </div>
      )}
      {(!developer || whole) && (
        <div
          className={styles.column}
          inert={developer && collapsed}
          aria-hidden={(developer && collapsed) || undefined}
        >
          <div className={styles.header}>
            {developer ? <span className={styles.heading}>{group.label}</span> : brand(true)}
            <span data-fades className={styles.environment}>
              {environment(developer ? 'short' : 'full', collapsed)}
            </span>
            {toggleButton(!(developer && collapsed))}
            {close && <span className={styles.toggle}>{close}</span>}
          </div>
          {onSearch && (
            <Tooltip label="Search" shortcut={searchShortcut} side="right">
              <div {...tipWhen(collapsed)} ref={searchBox} className={styles.search}>
                <SearchField
                  label="Find a page"
                  shortcut={searchShortcut}
                  onOpen={() => onSearch(searchBox.current?.querySelector('button') ?? null)}
                />
              </div>
            </Tooltip>
          )}
          <div className={styles.views} inert={collapsed}>
            <ViewSwitch view={view} onSwitch={onSwitchView} />
          </div>
          {writable && (
            <Tooltip label={actionLabel} shortcut={actionShortcut} side="right">
              <Button
                {...link}
                {...tipWhen(collapsed)}
                ref={developer && collapsed ? undefined : link.ref}
                variant="primary"
                size="lg"
                block
                leading={plus}
                aria-label={actionLabel}
                className={styles.action}
              >
                {actionLabel}
              </Button>
            </Tooltip>
          )}
          {publish}
          <ScrollBody ref={scroller} frameClassName={styles.middle} className={styles.scroll}>
            <KeepScroll place={`${name}-${view}-${developer ? group.name : ''}`} />
            <nav aria-label="Workspace pages">
              {developer ? (
                <NavGroup>{rows(group.items)}</NavGroup>
              ) : (
                menuGroups(view).map((value, index) => (
                  <NavGroup key={value.name} name={index ? value.name : undefined}>
                    {rows(value.items)}
                  </NavGroup>
                ))
              )}
            </nav>
            {whole && (
              <div data-fades className={styles.section} inert={collapsed}>
                <PageSection view={view} section={section} id={id} writable={writable} />
              </div>
            )}
          </ScrollBody>
          <div className={styles.footer}>
            {whole && setupShown && section !== 'home' && (
              <div data-fades className={styles.setup} inert={collapsed}>
                <AnnouncementCard
                  key={setup.next.id}
                  compact
                  chip={`Setup · ${setup.done} of ${setup.total}`}
                  action={setup.next.action}
                  actionHref={setup.next.href}
                  glow={setup.next.glow}
                  onDismiss={dismiss}
                >
                  {setup.next.text}
                </AnnouncementCard>
              </div>
            )}
            {!whole && (
              <div className={styles.extra}>
                {environment('dot')}
                {ring}
              </div>
            )}
            <AccountMenu
              {...account}
              side={collapsed ? 'right' : 'top'}
              align={collapsed ? 'end' : 'start'}
            >
              <PersonCard
                {...person}
                aria-label={personLabel}
                quota={quota}
                collapsed={collapsed}
              />
            </AccountMenu>
          </div>
        </div>
      )}
    </div>
  );
}

function useQuota(): Quota | null | undefined {
  const { data, isError } = useQuiet<SendingPolicy>('sending-policy', 30);
  if (!data) return isError ? null : undefined;
  if (!data.daily_limit || !data.usage) return null;
  return { used: data.usage.sent_24h + data.usage.reserved, limit: data.daily_limit };
}

const scrolled = new Map<string, number>();
function KeepScroll({ place }: { place: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const viewport = ref.current!.parentElement!.parentElement!;
    viewport.scrollTop = scrolled.get(place) ?? 0;
    return () => {
      scrolled.set(place, viewport.scrollTop);
    };
  }, [place]);
  return <span ref={ref} hidden />;
}

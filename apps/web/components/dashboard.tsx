'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { useTheme } from './theme-provider';
import { useDrafts } from './drafts';
import {
  ChevronsUpDown,
  Search,
  Sun,
  Moon,
  ArrowUpRight,
  LogOut,
  ChevronRight,
  PanelLeftClose,
  PanelLeft,
  Plug,
  Settings,
  ShieldCheck,
  Menu as MenuIcon,
  X,
} from 'lucide-react';
import { api, useApi } from '../lib/api';
import type { Session } from '../lib/api';
import { Button, Badge, ErrorBox, Loading } from './ui';
import { CommandPalette } from './command-palette';
import {
  landingPage,
  menuGroups,
  pageTitle,
  roleLabel,
  savedView,
  saveView,
  searchGroups,
  type WorkspaceView,
} from './navigation';
import navigationStyles from './command-palette.module.css';
import styles from './dashboard.module.css';
import {
  Workflows,
  Subscribers,
  ActivityPage,
  Domains,
  Emails,
  SettingsPages,
  Topics,
  Integrations,
  Suppressions,
} from './pages';
import { DeadLettersPage } from './dead-letters-page';
import { WebhooksPage, LogsPage, MetricsPage } from './operations-pages';
import { AudiencePage, TemplatesPage, BroadcastsPage } from './audience-pages';
import { PublicationPanel } from './publication-panel';
import { LayoutsPage, TranslationsPage } from './content-pages';
import { InboundPage } from './inbound-pages';
import { AutomationsPage } from './automation-pages';
import { WorkflowEditor } from './workflow-editor';
import { OverviewPage } from './overview-page';
import { HomePage } from './home-page';
import { MonitoringPage } from './monitoring-page';
import { TestInboxPage } from './test-inbox-page';
import { AlertsPage } from './alerts-page';
export function Dashboard(props: { section?: string; id?: string }) {
  const [signedOut, setSignedOut] = useState(false);
  if (signedOut) return <Loading />;
  return <Shell {...props} setSignedOut={setSignedOut} />;
}
function Shell({
  section,
  id,
  setSignedOut,
}: {
  section?: string;
  id?: string;
  setSignedOut: (value: boolean) => void;
}) {
  const session = useApi<Session>('session');
  const operator = useApi<unknown>('operator/session');
  const [chosenView, setChosenView] = useState<WorkspaceView>();
  const view = chosenView ?? (session.data ? savedView(session.data.user.id) : 'campaigns');
  const environments =
    useApi<{ id: string; name: string; novu_configured: boolean; bridge_url: string | null }[]>(
      'environments',
    );
  const router = useRouter(),
    client = useQueryClient();
  const [search, setSearch] = useState(false),
    [publishing, setPublishing] = useState(false),
    [shortcut, setShortcut] = useState('Ctrl K'),
    [collapsed, setCollapsed] = useState(false),
    [navigationOpen, setNavigationOpen] = useState(false),
    [switching, setSwitching] = useState(false),
    [error, setError] = useState<unknown>();
  const { theme, toggleTheme } = useTheme();
  const { confirmNavigation, confirmClearAll, clearAll } = useDrafts();
  const switchingRef = useRef(false);
  const desktopNavigation = useRef<HTMLElement>(null);
  const drawerNavigation = useRef<HTMLDivElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const publishFromNavigation = useRef(false);
  const publicationReturnTarget = useRef<HTMLElement | null>(null);
  const searchReturnTarget = useRef<HTMLElement | null>(null);
  const sessionRejected = Boolean(
    session.error && 'status' in session.error && session.error.status === 401,
  );
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('flare-sidebar-collapsed') === 'true');
    } catch {
      // Preferences are optional when browser storage is restricted.
    }
    setShortcut(/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K');
  }, []);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.repeat) {
        // Keep another dialog's draft and focus scope intact.
        if (!search && document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        if (!search && document.activeElement instanceof HTMLElement)
          searchReturnTarget.current = document.activeElement;
        setSearch((value) => !value);
      }
    };
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [search]);
  useEffect(() => {
    if (sessionRejected) {
      clearAll();
      client.clear();
      router.replace('/login?reason=session-expired');
      setSignedOut(true);
    }
  }, [sessionRejected, client, router, clearAll, setSignedOut]);
  useEffect(() => {
    const container = navigationOpen ? drawerNavigation.current : desktopNavigation.current;
    const active = container?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!container || !active || !container.clientHeight) return;
    const viewport = container.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    // Move only the navigation scroll area; never jump the document or steal focus.
    if (item.top < viewport.top + 12) container.scrollTop += item.top - viewport.top - 12;
    else if (item.bottom > viewport.bottom - 12)
      container.scrollTop += item.bottom - viewport.bottom + 12;
  }, [section, collapsed, navigationOpen, session.data]);
  const landing = session.data && !section ? `/${landingPage(view)}` : undefined;
  useEffect(() => {
    if (landing) router.replace(landing);
  }, [landing, router]);
  if (session.isPending || sessionRejected) return <Loading />;
  if (!session.data)
    return (
      <main className="page">
        <ErrorBox error={session.error} />
        <Link href="/login">Return to sign in</Link>
      </main>
    );
  if (!section) return <Loading />;
  const developer = view === 'developer';
  const data = session.data,
    organization = data.organizations.find((v) => v.id === data.principal.orgId),
    environment = organization?.environments.find((v) => v.id === data.principal.environmentId);
  const writable = data.principal.role !== 'viewer';
  const canPublish =
    developer && ['owner', 'admin'].includes(data.principal.role) && !data.principal.production;
  const activeEnvironment = environments.data?.find((v) => v.id === data.principal.environmentId);
  const change = async (orgId: string, environmentId: string) => {
    if (
      switchingRef.current ||
      (orgId === data.principal.orgId && environmentId === data.principal.environmentId)
    )
      return;
    if (!confirmClearAll()) return;
    switchingRef.current = true;
    setSwitching(true);
    setError(undefined);
    try {
      await api('session/switch', 'POST', { orgId, environmentId });
      clearAll();
      client.clear();
      router.push(`/${section}`);
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  };
  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem('flare-sidebar-collapsed', String(next));
    } catch {
      /* Keep this session usable. */
    }
  };
  const switchView = (next: WorkspaceView) => {
    if (next === view) return;
    const leaving = section === landingPage(view);
    if (leaving && !confirmNavigation()) return;
    saveView(data.user.id, next);
    setChosenView(next);
    if (leaving) router.push(`/${landingPage(next)}`);
  };
  const title = pageTitle(view, section);
  let content: React.ReactNode;
  if (section === 'home') content = <HomePage session={data} />;
  else if (section === 'overview')
    content = (
      <OverviewPage
        session={data}
        environmentName={environment?.name ?? 'Environment unavailable'}
      />
    );
  else if (section === 'workflows')
    content = id ? (
      <WorkflowEditor
        key={`${data.principal.environmentId}/${id}`}
        id={id}
        editable={writable && !data.principal.production}
      />
    ) : (
      <Workflows editable={writable && !data.principal.production} />
    );
  else if (section === 'subscribers') content = <Subscribers id={id} writable={writable} />;
  else if (section === 'activity') content = <ActivityPage id={id} writable={writable} />;
  else if (section === 'domains') content = <Domains id={id} writable={writable} />;
  else if (section === 'emails') content = <Emails id={id} writable={writable} />;
  else if (section === 'audience') content = <AudiencePage id={id} writable={writable} />;
  else if (section === 'templates')
    content = <TemplatesPage id={id} editable={writable && !data.principal.production} />;
  else if (section === 'layouts')
    content = <LayoutsPage id={id} editable={writable && !data.principal.production} />;
  else if (section === 'translations')
    content = <TranslationsPage editable={writable && !data.principal.production} />;
  else if (section === 'inbound') content = <InboundPage id={id} writable={writable} />;
  else if (section === 'automations')
    content = (
      <AutomationsPage
        id={id}
        editable={writable && !data.principal.production}
        writable={writable}
      />
    );
  else if (section === 'broadcasts') content = <BroadcastsPage id={id} writable={writable} />;
  else if (section === 'topics') content = <Topics writable={writable} />;
  else if (section === 'integrations') content = <Integrations writable={writable} />;
  else if (section === 'webhooks') content = <WebhooksPage id={id} writable={writable} />;
  else if (section === 'logs') content = <LogsPage id={id} />;
  else if (section === 'dead-letters') content = <DeadLettersPage writable={writable} />;
  else if (section === 'metrics' || section === 'analytics') content = <MetricsPage />;
  else if (section === 'suppressions') content = <Suppressions writable={writable} />;
  else if (section === 'monitoring') content = <MonitoringPage />;
  else if (section === 'test-inbox') content = <TestInboxPage id={id} writable={writable} />;
  else if (section === 'alerts') content = <AlertsPage writable={writable} />;
  else content = <SettingsPages section={section} session={data} />;
  const navigation = (
    <>
      <Link
        href={`/${landingPage(view)}`}
        className={`brand ${styles.brand}`}
        aria-label="Flare home"
        onClick={() => setNavigationOpen(false)}
      >
        <span className={`brand-mark ${styles.monogram}`} aria-hidden="true">
          f.
        </span>
        <span className={styles.wordmark}>
          Flare<span className={styles.wordmarkPeriod}>.</span>
        </span>
        <span className={`brand-version ${styles.edition}`}>WORKSPACE</span>
      </Link>
      <div className={`workspace-selectors ${styles.selectors}`}>
        <span className={styles.selectorCaption}>Your workspace</span>
        <label className={`organization-select ${styles.organization}`}>
          <span className={`org-avatar ${styles.organizationAvatar}`}>
            {organization?.name.slice(0, 1)}
          </span>
          <select
            aria-label="Organization"
            disabled={switching}
            value={organization?.id}
            onChange={(e) => {
              const next = data.organizations.find((v) => v.id === e.target.value);
              if (next?.environments[0]) void change(next.id, next.environments[0].id);
            }}
          >
            {data.organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
          <ChevronsUpDown size={13} />
        </label>
        <label
          className={`environment-select ${styles.environment}`}
          data-production={data.principal.production}
        >
          <span
            className={`status-dot ${data.principal.production ? 'production' : 'development'}`}
          />
          <select
            aria-label="Environment"
            disabled={switching}
            value={environment?.id}
            onChange={(e) => void change(data.principal.orgId, e.target.value)}
          >
            {organization?.environments.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name}
              </option>
            ))}
          </select>
          <ChevronsUpDown size={12} />
        </label>
      </div>
      <div className={styles.viewSwitch} role="group" aria-label="Dashboard view">
        {(
          [
            ['campaigns', 'Campaigns'],
            ['developer', 'Developer'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => switchView(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <nav aria-label="Workspace pages">
        {menuGroups(view).map((group, index) => (
          <div className={`nav-group ${styles.group}`} key={group.name}>
            <div className={`nav-label ${styles.groupLabel}`}>
              <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              {group.name}
            </div>
            {group.items.map(([href, label, Icon]) => (
              <Tooltip.Root key={href}>
                <Tooltip.Trigger asChild>
                  <Link
                    aria-label={label}
                    onClick={() => setNavigationOpen(false)}
                    href={`/${href}`}
                    className={`nav-link ${styles.navLink} ${section === href ? 'active' : ''}`}
                    aria-current={section === href ? 'page' : undefined}
                  >
                    <Icon size={17} />
                    <span>{label}</span>
                    {section === href && (
                      <ChevronRight className={styles.activeArrow} size={13} aria-hidden="true" />
                    )}
                  </Link>
                </Tooltip.Trigger>
                {collapsed && !navigationOpen && (
                  <Tooltip.Portal>
                    <Tooltip.Content className={styles.navTooltip} side="right" sideOffset={12}>
                      {label}
                    </Tooltip.Content>
                  </Tooltip.Portal>
                )}
              </Tooltip.Root>
            ))}
          </div>
        ))}
      </nav>
      {canPublish && (
        <Button
          className={`drawer-publication primary ${styles.drawerPublication}`}
          onClick={() => {
            publishFromNavigation.current = true;
            publicationReturnTarget.current = navigationTrigger.current;
            setNavigationOpen(false);
          }}
        >
          Publish changes <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
      )}
      <div className={`sidebar-bottom ${styles.footer}`}>
        <span>Built at Pareto Labs</span>
        <span>One place. Every message.</span>
      </div>
    </>
  );
  return (
    <Tooltip.Provider delayDuration={250}>
      <div
        className={`app-shell ${styles.shell} ${id && section === 'workflows' ? styles.editorShell : ''} ${collapsed ? 'sidebar-collapsed' : ''}`}
      >
        <a className="skip-link" href="#main-content">
          Skip to main content
        </a>
        <aside
          id="workspace-navigation"
          ref={desktopNavigation}
          className={`sidebar ${styles.sidebar}`}
          aria-label="Workspace navigation"
        >
          {navigation}
        </aside>
        <div className={`main-shell ${styles.main}`} aria-busy={switching}>
          <header className={`topbar ${styles.masthead}`}>
            <button
              className={`icon-button desktop-sidebar-toggle ${styles.desktopToggle}`}
              aria-label="Toggle sidebar"
              aria-controls="workspace-navigation"
              aria-expanded={!collapsed}
              onClick={toggleSidebar}
            >
              {collapsed ? <PanelLeft size={17} /> : <PanelLeftClose size={17} />}
            </button>
            <Dialog.Root open={navigationOpen} onOpenChange={setNavigationOpen}>
              <Dialog.Trigger asChild>
                <button
                  ref={navigationTrigger}
                  className={`icon-button mobile-navigation-toggle ${styles.mobileToggle}`}
                  aria-label="Open navigation"
                >
                  <MenuIcon size={20} />
                </button>
              </Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Overlay className={`navigation-overlay ${styles.navigationOverlay}`} />
                <Dialog.Content
                  ref={drawerNavigation}
                  className={`navigation-drawer ${styles.drawer}`}
                  onCloseAutoFocus={(event) => {
                    if (!publishFromNavigation.current) return;
                    event.preventDefault();
                    publishFromNavigation.current = false;
                    // Let the closing scope leave Radix’s stack before opening the next dialog.
                    queueMicrotask(() => {
                      if (!navigationTrigger.current?.isConnected) return;
                      navigationTrigger.current.focus();
                      setPublishing(true);
                    });
                  }}
                >
                  <Dialog.Title className="visually-hidden">Workspace navigation</Dialog.Title>
                  <Dialog.Description className="visually-hidden">
                    Choose your organization, environment or workspace page.
                  </Dialog.Description>
                  <Dialog.Close
                    className={`icon-button navigation-close ${styles.navigationClose}`}
                    aria-label="Close navigation"
                  >
                    <X size={20} />
                  </Dialog.Close>
                  {navigation}
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
            <div className={`mobile-workspace-context ${styles.mobileContext}`}>
              <strong>{title}</strong>
              <span>
                <i
                  className={`status-dot ${data.principal.production ? 'production' : 'development'}`}
                />
                {environment?.name ?? 'Environment unavailable'}
              </span>
            </div>
            <div className={`compact-context ${styles.compactContext}`}>
              <select
                aria-label="Organization on tablet"
                disabled={switching}
                value={organization?.id}
                onChange={(e) => {
                  const org = data.organizations.find((value) => value.id === e.target.value);
                  if (org?.environments[0]) void change(org.id, org.environments[0].id);
                }}
              >
                {data.organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Environment on tablet"
                disabled={switching}
                value={environment?.id}
                onChange={(e) => void change(data.principal.orgId, e.target.value)}
              >
                {organization?.environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </div>
            <div className={`breadcrumb ${styles.breadcrumb}`}>
              <span className={styles.breadcrumbRoot}>Workspace</span>{' '}
              <ChevronRight size={12} aria-hidden="true" />
              <span>{title}</span>
              {id && view === 'developer' && (
                <>
                  <ChevronRight size={13} />
                  <span className="mono">{id}</span>
                </>
              )}
            </div>
            <div className={`top-actions ${styles.topActions}`}>
              <button
                className={navigationStyles.searchTrigger}
                aria-label="Search pages"
                aria-haspopup="dialog"
                aria-expanded={search}
                title={`Search pages (${shortcut})`}
                onClick={(event) => {
                  searchReturnTarget.current = event.currentTarget;
                  setSearch(true);
                }}
              >
                <Search size={16} aria-hidden="true" />
                <span>Search pages</span>
                <kbd aria-hidden="true">{shortcut}</kbd>
              </button>
              {canPublish && (
                <Button
                  className={`compact ${styles.publish}`}
                  onClick={(event) => {
                    publicationReturnTarget.current = event.currentTarget;
                    setPublishing(true);
                  }}
                >
                  Publish changes
                  <ArrowUpRight size={14} />
                </Button>
              )}
              <button className="icon-button" aria-label="Toggle color theme" onClick={toggleTheme}>
                {theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}
              </button>
              <Menu.Root>
                <Menu.Trigger className={`user-avatar ${styles.avatar}`} aria-label="Account menu">
                  {data.user.name.slice(0, 2).toUpperCase()}
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Content className="menu" align="end">
                    <div className="menu-user">
                      <strong>{data.user.name}</strong>
                      <small>{data.user.email}</small>
                      <Badge>{roleLabel(data.principal.role)}</Badge>
                    </div>
                    <Menu.Item
                      className="menu-item"
                      onSelect={() => {
                        if (confirmNavigation()) router.push('/settings');
                      }}
                    >
                      <Settings size={15} />
                      Account settings
                    </Menu.Item>
                    {operator.isSuccess && (
                      <Menu.Item
                        className="menu-item"
                        onSelect={() => {
                          if (confirmNavigation()) router.push('/operator');
                        }}
                      >
                        <ShieldCheck size={15} />
                        Platform console
                      </Menu.Item>
                    )}
                    <Menu.Item
                      className="menu-item"
                      onSelect={() => {
                        if (!confirmClearAll()) return;
                        void api('auth/logout', 'POST', {})
                          .then(() => {
                            clearAll();
                            client.clear();
                            router.replace('/login');
                          })
                          .catch(setError);
                      }}
                    >
                      <LogOut size={15} />
                      Sign out
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu.Root>
            </div>
          </header>
          <div className={styles.contextBar} aria-label="Workspace context">
            <div className={styles.contextIdentity}>
              <span className={styles.contextLabel}>Workspace</span>
              <strong>{organization?.name ?? 'Workspace unavailable'}</strong>
            </div>
            <span className={styles.contextEnvironment} data-production={data.principal.production}>
              <i
                className={`status-dot ${data.principal.production ? 'production' : 'development'}`}
                aria-hidden="true"
              />
              {environment?.name ?? 'Environment unavailable'}
            </span>
            <span className={styles.contextRole}>
              <span className={styles.contextLabel}>Role</span> {roleLabel(data.principal.role)}
            </span>
            {switching && (
              <span className={styles.switchStatus} role="status">
                Switching workspace…
              </span>
            )}
            {developer && (
              <span className={styles.bridge}>
                <Plug size={13} aria-hidden="true" />
                {environments.isError
                  ? 'Bridge status unavailable'
                  : activeEnvironment?.bridge_url
                    ? 'Bridge configured'
                    : environments.isPending
                      ? 'Checking bridge'
                      : 'No bridge configured'}
              </span>
            )}
          </div>
          <ErrorBox error={error} />
          <main
            id="main-content"
            tabIndex={-1}
            className={id && section === 'workflows' ? 'editor-main' : 'page'}
            key={`${data.principal.environmentId}/${section}/${id ?? ''}`}
          >
            {content}
          </main>
        </div>
        {search && (
          <CommandPalette
            groups={searchGroups(view)}
            section={section}
            returnTarget={searchReturnTarget.current}
            onClose={() => setSearch(false)}
            onNavigate={(href) => {
              if (!confirmNavigation()) return;
              router.push(href);
              setSearch(false);
            }}
          />
        )}
        {publishing && (
          <PublicationPanel
            open={publishing}
            close={() => setPublishing(false)}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              publicationReturnTarget.current?.focus();
            }}
          />
        )}
      </div>
    </Tooltip.Provider>
  );
}

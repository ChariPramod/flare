'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { useTheme } from './theme-provider';
import { useDrafts } from './drafts';
import { ArrowUpRight, ChevronRight, Menu as MenuIcon, Moon, Search, Sun, X } from 'lucide-react';
import { api, useApi } from '../lib/api';
import type { Session } from '../lib/api';
import { Button, ErrorBox, Loading } from './ui';
import { CommandPalette } from './command-palette';
import { Avatar } from './ds/avatar';
import { Button as DsButton, IconButton } from './ds/button';
import { Drawer, DrawerClose, DrawerContent, DrawerTrigger } from './ds/drawer';
import {
  landingPage,
  pageTitle,
  savedView,
  saveView,
  searchGroups,
  type WorkspaceView,
} from './navigation';
import { PageTrailProvider, usePageTrail } from './page-trail';
import { AccountMenu } from './side-panel/account-menu';
import { setCollapsed, useCollapsed } from './side-panel/collapsed';
import { SidePanel } from './side-panel/side-panel';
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
  return (
    <PageTrailProvider>
      <Shell {...props} setSignedOut={setSignedOut} />
    </PageTrailProvider>
  );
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
  const router = useRouter(),
    client = useQueryClient(),
    creating = useSearchParams().get('create');
  const [search, setSearch] = useState(false),
    [publishing, setPublishing] = useState(false),
    [shortcut, setShortcut] = useState('Ctrl K'),
    [navigationOpen, setNavigationOpen] = useState(false),
    [switching, setSwitching] = useState(false),
    [error, setError] = useState<unknown>();
  const collapsed = useCollapsed();
  const { theme, toggleTheme } = useTheme();
  const trail = usePageTrail();
  const { confirmNavigation, confirmClearAll, clearAll } = useDrafts();
  const switchingRef = useRef(false);
  const mainAction = useRef<HTMLAnchorElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const afterNavigation = useRef<() => void>(undefined);
  const publicationReturnTarget = useRef<HTMLElement | null>(null);
  const searchReturnTarget = useRef<HTMLElement | null>(null);
  const sessionRejected = Boolean(
    session.error && 'status' in session.error && session.error.status === 401,
  );
  useEffect(() => {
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
    const listener = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'c' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        event.defaultPrevented
      )
        return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target?.isContentEditable ||
        target?.closest('input, textarea, select, [role="textbox"], [role="combobox"]') ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return;
      mainAction.current?.click();
    };
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);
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
  else if (section === 'broadcasts')
    content = <BroadcastsPage key={creating} id={id} writable={writable} />;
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
  const openSearch = (trigger: HTMLElement | null) => {
    searchReturnTarget.current = trigger;
    setSearch(true);
  };
  const account = {
    session: data,
    switching,
    operator: operator.isSuccess,
    changeOrganization: (orgId: string) => {
      const next = data.organizations.find((value) => value.id === orgId);
      if (next?.environments[0]) void change(next.id, next.environments[0].id);
    },
    open: (href: string) => {
      if (!confirmNavigation()) return;
      setNavigationOpen(false);
      router.push(href);
    },
    signOut: () => {
      if (!confirmClearAll()) return;
      void api('auth/logout', 'POST', {})
        .then(() => {
          clearAll();
          client.clear();
          router.replace('/login');
        })
        .catch(setError);
    },
  };
  const panel = {
    view,
    section,
    id,
    writable,
    account,
    onSwitchView: switchView,
    onChangeEnvironment: (environmentId: string) =>
      void change(data.principal.orgId, environmentId),
  };
  const leaveNavigation = (next: () => void) => {
    afterNavigation.current = next;
    setNavigationOpen(false);
  };
  const editing = Boolean(id && section === 'workflows');
  return (
    <div
      className={`${styles.shell} ${editing ? styles.editorShell : ''}`}
      data-collapsed={collapsed || undefined}
    >
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <aside id="workspace-navigation" className={styles.sidebar} aria-label="Workspace navigation">
        <SidePanel
          {...panel}
          collapsed={collapsed}
          onToggle={() => setCollapsed(!collapsed)}
          onSearch={openSearch}
          searchShortcut={shortcut.replace(' ', shortcut.startsWith('⌘') ? '' : '+')}
          mainAction={mainAction}
        />
      </aside>
      <div className={styles.main} aria-busy={switching}>
        <header className={styles.topbar}>
          <Drawer open={navigationOpen} onOpenChange={setNavigationOpen}>
            <DrawerTrigger asChild>
              <button
                ref={navigationTrigger}
                className={`${styles.iconButton} ${styles.mobileToggle}`}
                aria-label="Open navigation"
              >
                <MenuIcon size={20} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </DrawerTrigger>
            <DrawerContent
              side="left"
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                (event.currentTarget as HTMLElement).focus();
              }}
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('a[href]'))
                  setNavigationOpen(false);
              }}
              onCloseAutoFocus={(event) => {
                const next = afterNavigation.current;
                if (!next) return;
                event.preventDefault();
                afterNavigation.current = undefined;
                queueMicrotask(() => {
                  if (!navigationTrigger.current?.isConnected) return;
                  navigationTrigger.current.focus();
                  next();
                });
              }}
            >
              <Dialog.Title className="visually-hidden">Workspace navigation</Dialog.Title>
              <Dialog.Description className="visually-hidden">
                Choose your organization, environment or workspace page.
              </Dialog.Description>
              <SidePanel
                {...panel}
                name="drawer"
                onSearch={() => leaveNavigation(() => openSearch(navigationTrigger.current))}
                close={
                  <DrawerClose asChild>
                    <IconButton label="Close navigation" size="sm">
                      <X size={16} strokeWidth={1.6} aria-hidden="true" />
                    </IconButton>
                  </DrawerClose>
                }
                publish={
                  canPublish && (
                    <DsButton
                      variant="outline"
                      block
                      size="lg"
                      className={styles.drawerPublish}
                      leading={<ArrowUpRight size={16} strokeWidth={1.6} aria-hidden="true" />}
                      onClick={() => {
                        publicationReturnTarget.current = navigationTrigger.current;
                        leaveNavigation(() => setPublishing(true));
                      }}
                    >
                      Publish changes
                    </DsButton>
                  )
                }
              />
            </DrawerContent>
          </Drawer>
          <div className={styles.mobileContext}>
            <strong>{title}</strong>
            <span>
              <i data-production={data.principal.production} aria-hidden="true" />
              <span>{environment?.name ?? 'Environment unavailable'}</span>
            </span>
          </div>
          <div className={styles.breadcrumb}>
            <span>{organization?.name ?? 'Workspace'}</span>
            <ChevronRight size={14} strokeWidth={1.6} aria-hidden="true" />
            <span data-current={!(trail.length || (id && developer)) || undefined}>{title}</span>
            {trail.map((crumb, index) => (
              <Fragment key={`${index}/${crumb.label}`}>
                <ChevronRight size={14} strokeWidth={1.6} aria-hidden="true" />
                {crumb.href && index < trail.length - 1 ? (
                  <Link href={crumb.href}>{crumb.label}</Link>
                ) : (
                  <span data-current={index === trail.length - 1 || undefined}>{crumb.label}</span>
                )}
              </Fragment>
            ))}
            {!trail.length && id && developer && (
              <>
                <ChevronRight size={14} strokeWidth={1.6} aria-hidden="true" />
                <span className={styles.breadcrumbId} data-current>
                  {id}
                </span>
              </>
            )}
          </div>
          {switching && (
            <span className={styles.switchStatus} role="status">
              Switching workspace…
            </span>
          )}
          <div className={styles.topActions}>
            <button
              className={navigationStyles.searchTrigger}
              aria-label="Search pages"
              aria-haspopup="dialog"
              aria-expanded={search}
              title={`Search pages (${shortcut})`}
              onClick={(event) => openSearch(event.currentTarget)}
            >
              <Search size={18} strokeWidth={1.6} aria-hidden="true" />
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
                <ArrowUpRight size={16} strokeWidth={1.6} aria-hidden="true" />
              </Button>
            )}
            <button
              className={styles.iconButton}
              aria-label="Toggle color theme"
              onClick={toggleTheme}
            >
              {theme === 'light' ? (
                <Moon size={18} strokeWidth={1.6} aria-hidden="true" />
              ) : (
                <Sun size={18} strokeWidth={1.6} aria-hidden="true" />
              )}
            </button>
            <AccountMenu {...account} side="bottom" align="end">
              <button type="button" className={styles.avatar} aria-label="Account menu">
                <Avatar name={data.user.name} tone="sage" decorative />
              </button>
            </AccountMenu>
          </div>
        </header>
        <ErrorBox error={error} />
        <div
          className={styles.content}
          key={`${data.principal.environmentId}/${section}/${id ?? ''}`}
        >
          <main id="main-content" tabIndex={-1} className={editing ? 'editor-main' : 'page'}>
            {content}
          </main>
        </div>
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
  );
}

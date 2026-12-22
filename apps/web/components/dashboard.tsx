'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Menu as MenuIcon, Moon, Search, Sun, X } from 'lucide-react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, useApi, type Session } from '../lib/api';
import { BrandMark } from './brand-mark';
import { CommandPalette } from './command-palette';
import { useDrafts } from './drafts';
import { Avatar } from './ds/avatar';
import { Banner } from './ds/banner';
import { Breadcrumb } from './ds/breadcrumb';
import { Button, IconButton } from './ds/button';
import { useDelayed } from './ds/delayed';
import { Drawer, DrawerClose, DrawerContent, DrawerTrigger } from './ds/drawer';
import { EmptyState } from './ds/empty-state';
import { IconSwap } from './ds/motion';
import { Spinner } from './ds/spinner';
import { Tooltip } from './ds/tooltip';
import { HelpMenu } from './help-menu';
import {
  landingPage,
  pageTitle,
  savedView,
  saveView,
  searchGroups,
  type WorkspaceView,
} from './navigation';
import { PageTrailProvider, usePageTrail } from './page-trail';
import { PublicationPanel } from './publication-panel';
import { ShellSkeleton } from './shell-skeleton';
import { AccountMenu } from './side-panel/account-menu';
import { setCollapsed, useCollapsed } from './side-panel/collapsed';
import { SidePanel } from './side-panel/side-panel';
import { useTheme } from './theme-provider';
import { TourHost } from './tour/tour-host';
import { WorkspaceSession } from './workspace-page';
import styles from './dashboard.module.css';

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Dashboard({ children }: { children: ReactNode }) {
  const [signedOut, setSignedOut] = useState(false);
  const collapsed = useCollapsed();
  if (signedOut) return <ShellSkeleton collapsed={collapsed} visible={false} />;
  return (
    <PageTrailProvider>
      <Shell onSignedOut={() => setSignedOut(true)}>{children}</Shell>
    </PageTrailProvider>
  );
}

function Shell({ onSignedOut, children }: { onSignedOut: () => void; children: ReactNode }) {
  const { section, id: rest } = useParams<{ section?: string; id?: string[] }>();
  const path = usePathname();
  const address = `${path}?${useSearchParams()}`;
  const id = rest?.join('/');
  const session = useApi<Session>('session');
  const [chosenView, setChosenView] = useState<WorkspaceView>();
  const view = chosenView ?? (session.data ? savedView(session.data.user.id) : 'campaigns');
  const router = useRouter();
  const client = useQueryClient();
  const [search, setSearch] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [shortcut, setShortcut] = useState('Ctrl+K');
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<unknown>();
  const [seen, setSeen] = useState({ address, path, moved: false });
  if (seen.address !== address) {
    const moved = seen.path !== path;
    setSeen({ address, path, moved: seen.moved || moved });
    setNavigationOpen(false);
    if (moved) {
      setError(undefined);
      setSearch(false);
      setPublishing(false);
    }
  }
  const collapsed = useCollapsed();
  const { theme, toggleTheme } = useTheme();
  const trail = usePageTrail();
  const { confirmNavigation, confirmClearAll, clearAll } = useDrafts();
  const switchingRef = useRef(false);
  const mainAction = useRef<HTMLAnchorElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const afterNavigation = useRef<() => void>(undefined);
  const sessionRejected = Boolean(
    session.error && 'status' in session.error && session.error.status === 401,
  );
  const failed = !session.data && !session.isPending && !sessionRejected;
  const waiting = !failed && (!session.data || sessionRejected || !section);
  const waitingShown = useDelayed(waiting);
  const switchingShown = useDelayed(switching);
  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut('⌘K');
  }, []);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.repeat) {
        if (!search && document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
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
      onSignedOut();
    }
  }, [sessionRejected, client, router, clearAll, onSignedOut]);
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
  if (failed)
    return (
      <main className={styles.failure}>
        <EmptyState
          kind="failure"
          title="We could not open your workspace"
          headingLevel={2}
          action={
            <Button
              variant="primary"
              loading={session.isFetching}
              onClick={() => void session.refetch()}
            >
              Try again
            </Button>
          }
          secondary={
            <Button variant="ghost" href="/login">
              Return to sign in
            </Button>
          }
        >
          {words(session.error)}
        </EmptyState>
        {children}
      </main>
    );
  if (!session.data || !section || waiting || waitingShown)
    return (
      <ShellSkeleton collapsed={collapsed} visible={waitingShown}>
        {children}
      </ShellSkeleton>
    );
  const data = session.data;
  const organization = data.organizations.find((value) => value.id === data.principal.orgId);
  const environment = organization?.environments.find(
    (value) => value.id === data.principal.environmentId,
  );
  const writable = data.principal.role !== 'viewer';
  const canPublish =
    view === 'developer' &&
    ['owner', 'admin'].includes(data.principal.role) &&
    !data.principal.production;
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
      const next = await api<Session>('session').catch(() => undefined);
      clearAll();
      client.clear();
      if (next) client.setQueryData(['api', 'session'], next);
      router.push(`/${section}`);
      router.refresh();
    } catch (problem) {
      setError(problem);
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
  const openSearch = (trigger: HTMLElement | null) => {
    trigger?.focus({ preventScroll: true });
    setSearch(true);
  };
  const account = {
    session: data,
    switching,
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
          onSignedOut();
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
  const editing = Boolean(
    id &&
    (section === 'workflows' ||
      section === 'inboxes' ||
      (section === 'automations' && !id.startsWith('runs/'))),
  );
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
          searchShortcut={shortcut}
          mainAction={mainAction}
        />
      </aside>
      <div className={styles.main} aria-busy={switching}>
        <header className={styles.topbar}>
          <Drawer open={navigationOpen} onOpenChange={setNavigationOpen}>
            <DrawerTrigger asChild>
              <IconButton
                ref={navigationTrigger}
                label="Open navigation"
                className={`${styles.action} ${styles.phoneOnly}`}
              >
                <MenuIcon aria-hidden="true" />
              </IconButton>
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
                      <X aria-hidden="true" />
                    </IconButton>
                  </DrawerClose>
                }
                publish={
                  canPublish && (
                    <Button
                      variant="outline"
                      block
                      size="lg"
                      className={styles.drawerPublish}
                      leading={<ArrowUpRight aria-hidden="true" />}
                      onClick={() => leaveNavigation(() => setPublishing(true))}
                    >
                      Publish changes
                    </Button>
                  )
                }
              />
            </DrawerContent>
          </Drawer>
          <div className={styles.phoneTitle}>
            <span className={styles.mark} aria-hidden="true">
              <BrandMark />
            </span>
            <span className={styles.phoneWords}>
              <strong>{title}</strong>
              {!data.principal.production && (
                <span>{environment?.name ?? 'Environment unavailable'}</span>
              )}
            </span>
          </div>
          <Breadcrumb
            className={styles.breadcrumb}
            items={[
              { label: organization?.name ?? 'Workspace' },
              { label: title, href: `/${section}` },
              ...trail,
            ]}
          />
          {switching && (
            <span className={styles.switching} role="status">
              {switchingShown && <Spinner size={14} label={null} />}
              Switching workspace…
            </span>
          )}
          <div className={styles.actions}>
            {canPublish && (
              <Button
                variant="outline"
                size="sm"
                className={styles.publish}
                trailing={<ArrowUpRight aria-hidden="true" />}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  setPublishing(true);
                }}
              >
                Publish changes
              </Button>
            )}
            <Tooltip label="Search pages" shortcut={shortcut} side="bottom">
              <IconButton
                label="Search pages"
                className={styles.action}
                aria-haspopup="dialog"
                aria-expanded={search}
                onClick={(event) => openSearch(event.currentTarget)}
              >
                <Search aria-hidden="true" />
              </IconButton>
            </Tooltip>
            <HelpMenu
              userId={data.user.id}
              shortcut={shortcut}
              className={styles.action}
              onSearch={() => setSearch(true)}
            />
            <Tooltip label={theme === 'light' ? 'Dark theme' : 'Light theme'} side="bottom">
              <IconButton
                label="Toggle color theme"
                className={styles.action}
                onClick={toggleTheme}
              >
                <IconSwap
                  active={theme === 'dark'}
                  icon={<Moon aria-hidden="true" />}
                  activeIcon={<Sun aria-hidden="true" />}
                />
              </IconButton>
            </Tooltip>
            <AccountMenu {...account} side="bottom" align="end">
              <IconButton
                label="Account menu"
                className={`${styles.action} ${styles.phoneOnly} ${styles.account}`}
              >
                <Avatar name={data.user.name} tone="sage" decorative />
              </IconButton>
            </AccountMenu>
          </div>
        </header>
        {Boolean(error) && (
          <div className={styles.problem}>
            <Banner key={words(error)} tone="red" onDismiss={() => setError(undefined)}>
              {words(error)}
            </Banner>
          </div>
        )}
        <div
          className={styles.content}
          key={`${data.principal.environmentId}/${section}/${section === 'settings' ? '' : (id ?? '')}`}
        >
          <main
            id="main-content"
            tabIndex={-1}
            data-arriving={seen.moved || undefined}
            className={editing ? 'editor-main' : 'page'}
          >
            <WorkspaceSession value={data}>{children}</WorkspaceSession>
          </main>
        </div>
      </div>
      <CommandPalette
        open={search}
        onOpenChange={setSearch}
        groups={searchGroups(view)}
        section={section}
        onNavigate={(href) => {
          if (!confirmNavigation()) return;
          router.push(href);
          setSearch(false);
        }}
      />
      <TourHost
        session={data}
        view={view}
        section={section}
        id={id}
        onSwitchView={(next) => {
          saveView(data.user.id, next);
          setChosenView(next);
        }}
        onOpen={(href) => {
          if (!confirmNavigation()) return false;
          router.push(href);
          return true;
        }}
      />
      <PublicationPanel open={publishing} close={() => setPublishing(false)} />
    </div>
  );
}

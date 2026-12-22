'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { landingPage, pageId, type WorkspaceView } from '../../../components/navigation';
import { PageSection } from '../../../components/side-panel/page-section';
import {
  PanelLoad,
  type AutomationRow,
  type Load,
} from '../../../components/side-panel/sections/data';
import { SidePanel } from '../../../components/side-panel/side-panel';
import { answer, sampleAnswers, sampleSession } from './side-panel-sample';
import styles from './side-panel.module.css';

const never = () => () => undefined;
const useMounted = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

function open(id: string, verified: boolean, production: boolean) {
  for (const key of Object.keys(localStorage)) if (key.includes(id)) localStorage.removeItem(key);
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false } },
  });
  const answers = sampleAnswers(verified);
  client.setQueryData(['api', 'session'], sampleSession(id, production));
  const load = (async (path) =>
    client.getQueryData(['api', path]) ?? answer(answers, path)) as Load;
  return { client, load };
}

function SampleWorkspace({
  id,
  verified = true,
  production = true,
  children,
}: {
  id: string;
  verified?: boolean;
  production?: boolean;
  children: ReactNode;
}) {
  const [{ client, load }] = useState(() => open(id, verified, production));
  const guard = (event: MouseEvent) => {
    const target = event.target as Element;
    if (target.closest('a')) event.preventDefault();
    const button = target.closest('[data-page-section] button');
    if (!button) return;
    event.stopPropagation();
    if (button.role !== 'switch') return;
    client.setQueryData<AutomationRow[]>(['api', 'automations'], (rows) =>
      rows?.map((row) =>
        button.ariaLabel === `Run ${row.name}` ? { ...row, enabled: !row.enabled } : row,
      ),
    );
  };
  return (
    <QueryClientProvider client={client}>
      <PanelLoad value={load}>
        <div className={styles.workspace} onClickCapture={guard}>
          {children}
        </div>
      </PanelLoad>
    </QueryClientProvider>
  );
}

function LivePanel({
  id,
  start,
  startSection,
  startCollapsed = false,
}: {
  id: string;
  start: WorkspaceView;
  startSection: string;
  startCollapsed?: boolean;
}) {
  const [{ view, section }, setPlace] = useState({ view: start, section: startSection });
  const [production, setProduction] = useState(true);
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const session = sampleSession(id, production);
  const none = () => undefined;
  return (
    <div
      className={styles.frame}
      data-collapsed={collapsed || undefined}
      onClick={(event) => {
        const href = (event.target as Element).closest('nav a')?.getAttribute('href');
        if (href) setPlace({ view, section: pageId(href.slice(1)) });
      }}
    >
      <SidePanel
        name={id}
        view={view}
        section={section}
        writable
        collapsed={collapsed}
        searchShortcut="⌘K"
        account={{
          session,
          switching: false,
          operator: false,
          changeOrganization: none,
          open: none,
          signOut: none,
        }}
        onToggle={() => setCollapsed(!collapsed)}
        onSwitchView={(next) => setPlace({ view: next, section: landingPage(next) })}
        onChangeEnvironment={() => setProduction(!production)}
        onSearch={none}
      />
    </div>
  );
}

export function SamplePanel(props: Parameters<typeof LivePanel>[0]) {
  if (!useMounted()) return <div className={styles.frame} />;
  return (
    <SampleWorkspace id={props.id} verified={false}>
      <LivePanel {...props} />
    </SampleWorkspace>
  );
}

export function SampleSections({
  id,
  view,
  pages,
}: {
  id: string;
  view: WorkspaceView;
  pages: readonly (readonly [section: string, label: string, selected?: string])[];
}) {
  const mounted = useMounted();
  const cards = pages.map(([section, label, selected]) => (
    <div key={section} className={styles.sectionState}>
      <div className={styles.card} data-view={view}>
        {mounted && <PageSection view={view} section={section} id={selected} writable />}
      </div>
      <span className={styles.caption}>{label}</span>
    </div>
  ));
  if (!mounted) return <div className={styles.sections}>{cards}</div>;
  return (
    <SampleWorkspace id={id} production={false}>
      <div className={styles.sections}>{cards}</div>
    </SampleWorkspace>
  );
}

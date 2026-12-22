'use client';
import { SearchX } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { createContext, use } from 'react';
import type { Session } from '../lib/api';
import { AlertsPage } from './alerts-page';
import { AudiencePage, BroadcastsPage, TemplatesPage } from './audience-pages';
import { AutomationsPage } from './automation-pages';
import { ImagesPage } from './content-images';
import { LayoutsPage, TranslationsPage } from './content-pages';
import { DeadLettersPage } from './dead-letters-page';
import { Button } from './ds/button';
import { EmptyState } from './ds/empty-state';
import { PageBody } from './ds/page-layout';
import { HomePage } from './home-page';
import { InboundPage } from './inbound-pages';
import { MonitoringPage } from './monitoring-page';
import { InboxesPage } from './inboxes/inboxes-page';
import { LogsPage, MetricsPage, WebhooksPage } from './operations-pages';
import { OverviewPage } from './overview-page';
import {
  ActivityPage,
  Domains,
  Emails,
  Integrations,
  SettingsPages,
  Subscribers,
  Suppressions,
  Topics,
  Workflows,
} from './pages';
import { TestInboxPage } from './test-inbox-page';
import { WorkflowEditor } from './workflow-editor';

export const WorkspaceSession = createContext<Session | null>(null);

export function WorkspacePage({ section, id }: { section: string; id?: string }) {
  const session = use(WorkspaceSession);
  const creating = useSearchParams().get('create');
  if (!session) return null;
  const { principal, organizations } = session;
  const writable = principal.role !== 'viewer';
  const editable = writable && !principal.production;
  switch (section) {
    case 'home':
      return <HomePage session={session} />;
    case 'overview': {
      const environment = organizations
        .find((value) => value.id === principal.orgId)
        ?.environments.find((value) => value.id === principal.environmentId);
      return (
        <OverviewPage
          session={session}
          environmentName={environment?.name ?? 'Environment unavailable'}
        />
      );
    }
    case 'workflows':
      return id ? (
        <WorkflowEditor id={id} editable={editable} writable={writable} />
      ) : (
        <Workflows editable={editable} />
      );
    case 'subscribers':
      return <Subscribers id={id} writable={writable} />;
    case 'activity':
      return <ActivityPage id={id} writable={writable} />;
    case 'domains':
      return <Domains id={id} writable={writable} />;
    case 'emails':
      return <Emails id={id} writable={writable} />;
    case 'audience':
      return <AudiencePage id={id} writable={writable} />;
    case 'templates':
      return <TemplatesPage id={id} writable={writable} editable={editable} />;
    case 'images':
      return <ImagesPage writable={writable} />;
    case 'layouts':
      return <LayoutsPage id={id} writable={writable} editable={editable} />;
    case 'translations':
      return <TranslationsPage writable={writable} editable={editable} />;
    case 'inbound':
      return <InboundPage id={id} writable={writable} />;
    case 'inboxes':
      return <InboxesPage id={id} writable={writable} />;
    case 'automations':
      return <AutomationsPage id={id} editable={editable} writable={writable} />;
    case 'broadcasts':
      return <BroadcastsPage key={creating} id={id} writable={writable} />;
    case 'topics':
      return <Topics id={id} writable={writable} />;
    case 'integrations':
      return <Integrations writable={writable} />;
    case 'webhooks':
      return <WebhooksPage id={id} writable={writable} />;
    case 'logs':
      return <LogsPage id={id} writable={writable} />;
    case 'dead-letters':
      return <DeadLettersPage writable={writable} />;
    case 'metrics':
    case 'analytics':
      return <MetricsPage />;
    case 'suppressions':
      return <Suppressions writable={writable} />;
    case 'monitoring':
      return <MonitoringPage />;
    case 'test-inbox':
      return <TestInboxPage id={id} writable={writable} />;
    case 'alerts':
      return <AlertsPage writable={writable} />;
    case 'api-keys':
    case 'environments':
    case 'bridge':
    case 'team':
    case 'settings':
      return <SettingsPages section={section} session={session} />;
    default:
      return (
        <PageBody>
          <EmptyState
            icon={<SearchX />}
            headingLevel={1}
            title="This page does not exist"
            action={
              <Button href="/home" variant="outline">
                Go to Home
              </Button>
            }
          >
            Check the address, or open a page from the side panel.
          </EmptyState>
        </PageBody>
      );
  }
}

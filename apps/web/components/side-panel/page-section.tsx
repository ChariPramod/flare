'use client';
import { Component, type ComponentType, type ReactNode } from 'react';
import { SettingsSection, TeamSection } from './sections/account';
import { AutomationsSection } from './sections/automations';
import { CampaignsSection, ResultsSection, TemplatesSection } from './sections/campaigns';
import { ContactsSection } from './sections/contacts';
import {
  KeysSection,
  LogsSection,
  MonitoringSection,
  RunsSection,
  WebhooksSection,
} from './sections/developer';
import { HomeSection, LastDay } from './sections/home';
import { InboxesSection } from './sections/inboxes';
import {
  DomainsSection,
  SentSection,
  SuppressionsSection,
  TestInboxSection,
} from './sections/sending';
import type { SectionProps } from './sections/types';
import styles from './sections/sections.module.css';

export type PageSectionProps = SectionProps;

const sections: Record<string, ComponentType<SectionProps>> = {
  home: HomeSection,
  broadcasts: CampaignsSection,
  audience: ContactsSection,
  templates: TemplatesSection,
  automations: AutomationsSection,
  metrics: ResultsSection,
  analytics: ResultsSection,
  domains: DomainsSection,
  suppressions: SuppressionsSection,
  'test-inbox': TestInboxSection,
  inboxes: InboxesSection,
  team: TeamSection,
  settings: SettingsSection,
  monitoring: MonitoringSection,
  logs: LogsSection,
  'api-keys': KeysSection,
  webhooks: WebhooksSection,
  workflows: RunsSection,
  emails: ({ view }) =>
    view === 'developer' ? (
      <>
        <LastDay card />
        <SentSection />
      </>
    ) : (
      <SentSection />
    ),
};

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function PageSection(props: PageSectionProps) {
  const Block = Object.hasOwn(sections, props.section) ? sections[props.section] : undefined;
  if (!Block) return null;
  return (
    <div className={styles.stack} data-page-section={props.section}>
      <Quiet key={props.section}>
        <Block {...props} />
      </Quiet>
    </div>
  );
}

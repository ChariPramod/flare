'use client';

import { CommandDialog } from './ds/command';
import { pageId, type NavigationGroup } from './navigation';

const details: Record<string, { description: string; keywords: string }> = {
  home: {
    description: 'Your campaigns, contacts and next steps',
    keywords: 'start checklist getting started campaign dashboard',
  },
  overview: {
    description: 'Your workspace at a glance',
    keywords: 'home dashboard quota readiness',
  },
  workflows: {
    description: 'Build and test notification flows',
    keywords: 'canvas steps channels trigger',
  },
  subscribers: {
    description: 'People, preferences and their Inbox',
    keywords: 'users recipients notifications in-app',
  },
  topics: { description: 'Group subscribers for notifications', keywords: 'membership groups' },
  activity: {
    description: 'Follow workflow runs and channel progress',
    keywords: 'timeline history events status',
  },
  integrations: {
    description: 'Connect delivery providers',
    keywords: 'channels credentials smtp sms push chat',
  },
  layouts: {
    description: 'Shared wrappers for email content',
    keywords: 'header footer body design',
  },
  translations: {
    description: 'Manage content in different languages',
    keywords: 'locale localization dictionary',
  },
  emails: {
    description: 'Send email and inspect each message',
    keywords: 'outbound compose schedule attachments',
  },
  domains: {
    description: 'Verify senders and check DNS readiness',
    keywords: 'spf dkim dmarc ownership',
  },
  audience: {
    description: 'People, lists, segments and topics',
    keywords: 'audience import export csv mailing lists custom fields properties',
  },
  broadcasts: {
    description: 'Write, schedule and send email campaigns',
    keywords: 'broadcasts marketing bulk recipients newsletter',
  },
  automations: {
    description: 'Build event-driven email sequences',
    keywords: 'journey rules wait steps',
  },
  templates: {
    description: 'Create and version reusable email content',
    keywords: 'html drafts editor design',
  },
  images: {
    description: 'Upload and reuse logos and photos',
    keywords: 'pictures logo photo upload media library assets',
  },
  inbound: {
    description: 'Read incoming messages and attachments',
    keywords: 'inbound receive mime forwarding',
  },
  inboxes: {
    description: 'Answer support@ and other shared addresses as a team',
    keywords: 'conversations threads replies support helpdesk drafts assistant agent',
  },
  suppressions: {
    description: 'Review addresses blocked from sending',
    keywords: 'bounce complaint unsubscribe restrictions',
  },
  monitoring: {
    description: 'See delivery, bounces and usage as they happen',
    keywords: 'live deliverability latency providers links limits',
  },
  'test-inbox': {
    description: 'Read emails your application sent while testing',
    keywords: 'capture sandbox preview codes links',
  },
  alerts: {
    description: 'Get told when bounces, delays or limits need you',
    keywords: 'rules thresholds notify incidents',
  },
  webhooks: {
    description: 'Deliver events to your applications',
    keywords: 'callbacks endpoints replay signature',
  },
  logs: {
    description: 'Inspect requests and troubleshoot errors',
    keywords: 'diagnostics debugging http search',
  },
  metrics: {
    description: 'Understand delivery and engagement',
    keywords: 'results analytics opens clicks performance',
  },
  'dead-letters': {
    description: 'Inspect failed work and eligible retries',
    keywords: 'recovery redrive queue errors',
  },
  'api-keys': {
    description: 'Manage credentials for your applications',
    keywords: 'tokens access authentication scope',
  },
  environments: {
    description: 'Configure Development and Production',
    keywords: 'application id settings',
  },
  bridge: {
    description: 'Configure the workflow engine connection',
    keywords: 'endpoint url workflow code',
  },
  team: {
    description: 'Invite teammates and manage their roles',
    keywords: 'members permissions access',
  },
  settings: {
    description: 'Your profile, security and audit history',
    keywords: 'account mfa password authenticator two factor delivery mode',
  },
};

export function CommandPalette({
  open,
  onOpenChange,
  groups,
  section,
  onNavigate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: NavigationGroup[];
  section: string;
  onNavigate: (href: string) => void;
}) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search workspace"
      label="Search pages"
      placeholder="Try workflows, DNS or preferences…"
      groups={groups.map(({ name, items }) => ({
        heading: name,
        items: items.map(([page, title, Icon]) => ({
          id: page,
          title,
          hint: details[page]?.description,
          keywords: `${details[page]?.description ?? ''} ${details[page]?.keywords ?? ''}`,
          icon: <Icon size={16} strokeWidth={1.6} />,
          note: page === pageId(section) ? 'Current' : undefined,
        })),
      }))}
      onSelect={(entry) => onNavigate(`/${entry.id}`)}
    />
  );
}

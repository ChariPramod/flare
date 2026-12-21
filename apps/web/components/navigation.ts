import {
  Activity,
  BarChart3,
  BellRing,
  Box,
  Code2,
  FileText,
  Gauge,
  Globe,
  House,
  Inbox,
  KeyRound,
  Layers,
  LayoutDashboard,
  Mail,
  Plug,
  Send,
  Settings,
  ShieldBan,
  Users,
  Webhook,
  Workflow,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type NavigationItem = [string, string, LucideIcon];
export type NavigationGroup = { name: string; items: NavigationItem[] };
export type WorkspaceView = 'campaigns' | 'developer';

const pages = {
  home: ['Home', House],
  overview: ['Overview', LayoutDashboard],
  workflows: ['Workflows', Workflow],
  subscribers: ['Subscribers', Users],
  topics: ['Topics', Layers],
  activity: ['Activity feed', Activity],
  integrations: ['Integrations', Plug],
  layouts: ['Layouts', Layers],
  translations: ['Translations', FileText],
  broadcasts: ['Campaigns', Send],
  audience: ['Contacts', Users],
  templates: ['Templates', Code2],
  automations: ['Automations', Workflow],
  emails: ['Emails', Mail],
  domains: ['Domains', Globe],
  inbound: ['Received email', Mail],
  suppressions: ['Suppressions', ShieldBan],
  'test-inbox': ['Test inbox', Inbox],
  metrics: ['Metrics', BarChart3],
  monitoring: ['Monitoring', Gauge],
  alerts: ['Alerts', BellRing],
  logs: ['Logs', FileText],
  'dead-letters': ['Dead letters', ShieldBan],
  webhooks: ['Webhooks', Webhook],
  'api-keys': ['API keys', KeyRound],
  environments: ['Environments', Box],
  bridge: ['Bridge', Code2],
  team: ['Team', Users],
  settings: ['Settings', Settings],
} satisfies Record<string, [string, LucideIcon]>;
type PageId = keyof typeof pages;

const views: Record<WorkspaceView, { name: string; items: PageId[] }[]> = {
  campaigns: [
    {
      name: 'CAMPAIGNS',
      items: ['home', 'broadcasts', 'audience', 'templates', 'automations', 'metrics'],
    },
    { name: 'SENDING', items: ['domains', 'emails', 'suppressions', 'test-inbox'] },
    { name: 'ACCOUNT', items: ['team', 'settings'] },
  ],
  developer: [
    {
      name: 'NOTIFICATIONS',
      items: [
        'overview',
        'workflows',
        'subscribers',
        'topics',
        'activity',
        'integrations',
        'layouts',
        'translations',
      ],
    },
    { name: 'CAMPAIGNS', items: ['broadcasts', 'audience', 'templates', 'automations'] },
    { name: 'EMAIL', items: ['emails', 'domains', 'inbound', 'suppressions', 'test-inbox'] },
    { name: 'MONITORING', items: ['monitoring', 'metrics', 'alerts', 'logs', 'dead-letters'] },
    {
      name: 'CONFIGURATION',
      items: ['api-keys', 'webhooks', 'environments', 'bridge', 'team', 'settings'],
    },
  ],
};
const campaignLabels: Partial<Record<PageId, string>> = {
  emails: 'Sent emails',
  metrics: 'Results',
};
const item = (view: WorkspaceView, id: PageId): NavigationItem => [
  id,
  (view === 'campaigns' && campaignLabels[id]) || pages[id][0],
  pages[id][1],
];

export function menuGroups(view: WorkspaceView): NavigationGroup[] {
  return views[view].map(({ name, items }) => ({ name, items: items.map((id) => item(view, id)) }));
}

export function searchGroups(view: WorkspaceView): NavigationGroup[] {
  const shown = new Set(views[view].flatMap((group) => group.items));
  const rest = (Object.keys(pages) as PageId[]).filter((id) => !shown.has(id));
  return [
    ...menuGroups(view),
    {
      name: view === 'campaigns' ? 'DEVELOPER PAGES' : 'CAMPAIGNS VIEW',
      items: rest.map((id) => item(view, id)),
    },
  ];
}

export function pageTitle(view: WorkspaceView, section: string) {
  const id = section === 'analytics' ? 'metrics' : section;
  return id in pages ? item(view, id as PageId)[1] : 'Workspace';
}

export const landingPage = (view: WorkspaceView) => (view === 'developer' ? 'overview' : 'home');

const viewKey = (userId: string) => `flare-view:${userId}`;
export function savedView(userId: string): WorkspaceView {
  try {
    return localStorage.getItem(viewKey(userId)) === 'developer' ? 'developer' : 'campaigns';
  } catch {
    return 'campaigns';
  }
}
export function saveView(userId: string, view: WorkspaceView) {
  try {
    localStorage.setItem(viewKey(userId), view);
  } catch {
    return;
  }
}

export const roles: Record<string, { label: string; help: string }> = {
  owner: { label: 'Owner', help: 'Full control, including who else is an owner.' },
  admin: { label: 'Admin', help: 'Everything an editor can do, and manages the team.' },
  developer: { label: 'Editor', help: 'Creates campaigns, manages contacts and sends email.' },
  viewer: { label: 'Viewer', help: 'Looks at everything, changes nothing.' },
};
export const roleLabel = (role: string) => roles[role]?.label ?? role;

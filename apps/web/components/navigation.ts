import {
  Activity,
  Bell,
  Boxes,
  Cable,
  ChartColumn,
  Gauge,
  Globe,
  House,
  Images,
  Inbox,
  KeyRound,
  Languages,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Mail,
  MailOpen,
  MailX,
  MessagesSquare,
  PanelsTopLeft,
  Plug,
  ScrollText,
  Send,
  Settings,
  ShieldBan,
  SlidersHorizontal,
  TriangleAlert,
  UserRound,
  Users,
  UsersRound,
  Webhook,
  Workflow,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type NavigationItem = [string, string, LucideIcon];
export type NavigationGroup = { name: string; items: NavigationItem[] };
export type RailGroup = NavigationGroup & { label: string; Icon: LucideIcon };
export type WorkspaceView = 'campaigns' | 'developer';

const pages = {
  home: ['Home', House],
  overview: ['Overview', LayoutDashboard],
  workflows: ['Workflows', Workflow],
  subscribers: ['Subscribers', UserRound],
  topics: ['Topics', Layers],
  activity: ['Activity feed', Activity],
  integrations: ['Integrations', Plug],
  layouts: ['Layouts', PanelsTopLeft],
  translations: ['Translations', Languages],
  broadcasts: ['Campaigns', Send],
  audience: ['Contacts', Users],
  templates: ['Templates', LayoutTemplate],
  images: ['Images', Images],
  automations: ['Automations', Workflow],
  emails: ['Emails', Mail],
  domains: ['Domains', Globe],
  inbound: ['Received email', MailOpen],
  inboxes: ['Inboxes', MessagesSquare],
  suppressions: ['Suppressions', ShieldBan],
  'test-inbox': ['Test inbox', Inbox],
  metrics: ['Metrics', ChartColumn],
  monitoring: ['Monitoring', Activity],
  alerts: ['Alerts', TriangleAlert],
  logs: ['Logs', ScrollText],
  'dead-letters': ['Dead letters', MailX],
  webhooks: ['Webhooks', Webhook],
  'api-keys': ['API keys', KeyRound],
  environments: ['Environments', Boxes],
  bridge: ['Bridge', Cable],
  team: ['Team', UsersRound],
  settings: ['Settings', Settings],
} satisfies Record<string, [string, LucideIcon]>;
type PageId = keyof typeof pages;

const views: Record<WorkspaceView, { name: string; items: PageId[] }[]> = {
  campaigns: [
    {
      name: 'CAMPAIGNS',
      items: ['home', 'broadcasts', 'audience', 'templates', 'images', 'automations', 'metrics'],
    },
    { name: 'SENDING', items: ['domains', 'emails', 'inboxes', 'suppressions', 'test-inbox'] },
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
    { name: 'CAMPAIGNS', items: ['broadcasts', 'audience', 'templates', 'images', 'automations'] },
    {
      name: 'EMAIL',
      items: ['emails', 'domains', 'inboxes', 'inbound', 'suppressions', 'test-inbox'],
    },
    { name: 'MONITORING', items: ['monitoring', 'metrics', 'alerts', 'logs', 'dead-letters'] },
    {
      name: 'CONFIGURATION',
      items: ['api-keys', 'webhooks', 'environments', 'bridge', 'team', 'settings'],
    },
  ],
};
const accountPages: PageId[] = ['team', 'settings'];
const railGroups: Record<string, [string, LucideIcon]> = {
  NOTIFICATIONS: ['Notifications', Bell],
  CAMPAIGNS: ['Campaigns', Send],
  EMAIL: ['Email', Mail],
  MONITORING: ['Monitoring', Gauge],
  CONFIGURATION: ['Configuration', SlidersHorizontal],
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

export function developerGroups(): RailGroup[] {
  return menuGroups('developer').map((group) => {
    const [label, Icon] = railGroups[group.name]!;
    return { ...group, label, Icon };
  });
}

export function searchGroups(view: WorkspaceView): NavigationGroup[] {
  const account = view === 'campaigns' ? accountPages : [];
  const shown = new Set([...views[view].flatMap((group) => group.items), ...account]);
  const rest = (Object.keys(pages) as PageId[]).filter((id) => !shown.has(id));
  return [
    ...menuGroups(view),
    ...(account.length ? [{ name: 'ACCOUNT', items: account.map((id) => item(view, id)) }] : []),
    {
      name: view === 'campaigns' ? 'DEVELOPER PAGES' : 'CAMPAIGNS VIEW',
      items: rest.map((id) => item(view, id)),
    },
  ];
}

export const pageId = (section: string) => (section === 'analytics' ? 'metrics' : section);

export function pageTitle(view: WorkspaceView, section: string) {
  const id = pageId(section);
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

const groupKey = (userId: string) => `flare-group:${userId}`;
export function savedGroup(userId: string, section: string): string {
  const page = pageId(section);
  const owner = views.developer.find((group) => (group.items as string[]).includes(page));
  let saved: string[] = [];
  try {
    saved = localStorage.getItem(groupKey(userId))?.split(':') ?? [];
  } catch {
    saved = [];
  }
  const [savedPage, name] = saved;
  const known = views.developer.some((group) => group.name === name);
  if (known && name && (savedPage === page || !owner)) return name;
  return owner?.name ?? views.developer[0]!.name;
}
export function saveGroup(userId: string, section: string, group: string) {
  try {
    localStorage.setItem(groupKey(userId), `${pageId(section)}:${group}`);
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

import {
  Braces,
  Database,
  FileClock,
  KeySquare,
  Plug,
  Send,
  SquareTerminal,
  UserRound,
  Building2,
  type LucideIcon,
} from 'lucide-react';

export type SettingsPart = {
  id: string;
  label: string;
  title: string;
  description: string;
  icon: LucideIcon;
  wide?: boolean;
};

export const settingsGroups: { label: string; parts: SettingsPart[] }[] = [
  {
    label: 'You',
    parts: [
      {
        id: 'account',
        label: 'Account',
        title: 'Your account',
        description: 'Your name, and how Flare looks and behaves for you.',
        icon: UserRound,
      },
      {
        id: 'security',
        label: 'Security',
        title: 'Security',
        description: 'Your password, a second step at sign-in, and where you are signed in.',
        icon: KeySquare,
      },
    ],
  },
  {
    label: 'Workspace',
    parts: [
      {
        id: 'workspace',
        label: 'Workspace',
        title: 'Workspace',
        description: 'Names and ids of your organization and environments, and what you may do.',
        icon: Building2,
      },
      {
        id: 'sending',
        label: 'Sending',
        title: 'Sending',
        description: 'Where email goes, who it comes from, and how much you may send.',
        icon: Send,
      },
      {
        id: 'privacy',
        label: 'Data and privacy',
        title: 'Data and privacy',
        description: 'What Flare keeps from your emails and requests, and for how long.',
        icon: Database,
      },
    ],
  },
  {
    label: 'Developers',
    parts: [
      {
        id: 'api',
        label: 'API and SMTP',
        title: 'API and SMTP',
        description: 'Everything your code needs to connect to this environment.',
        icon: Plug,
      },
      {
        id: 'console',
        label: 'API console',
        title: 'API console',
        description: 'Send a real request from here, as yourself, and read what comes back.',
        icon: SquareTerminal,
        wide: true,
      },
      {
        id: 'code',
        label: 'As code',
        title: 'Settings as code',
        description: 'Read, edit and apply every setting of this environment as JSON.',
        icon: Braces,
        wide: true,
      },
    ],
  },
  {
    label: 'History',
    parts: [
      {
        id: 'audit-log',
        label: 'Audit log',
        title: 'Audit log',
        description: 'Every change people and API keys made in this workspace.',
        icon: FileClock,
        wide: true,
      },
    ],
  },
];

export const settingsParts = settingsGroups.flatMap(({ parts }) => parts);
export const settingsHref = (part: string) =>
  part === 'account' ? '/settings' : `/settings/${part}`;
export const settingsPart = (id = 'account') => settingsParts.find((part) => part.id === id);

const anchors: Record<string, string> = {
  profile: 'account',
  security: 'security',
  sessions: 'security#sessions',
  sending: 'sending',
  'audit-log': 'audit-log',
};
export const oldAnchor = (hash: string) => {
  const place = anchors[hash.replace(/^#/, '')];
  return place && place !== 'account' ? settingsHref(place) : undefined;
};

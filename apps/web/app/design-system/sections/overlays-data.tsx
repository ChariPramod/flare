import {
  ChartColumn,
  Download,
  Filter,
  Globe,
  House,
  KeyRound,
  LayoutTemplate,
  Plus,
  Send,
  UserPlus,
  Users,
  Workflow,
} from 'lucide-react';
import type { CommandGroup } from '../../../components/ds/command';

export const campaigns = [
  { name: 'Autumn sale, last call', status: 'Sent' },
  { name: 'Welcome to Northwind', status: 'Thu 14:30' },
  { name: 'Year in review', status: 'Draft' },
];

export const commands: CommandGroup[] = [
  {
    heading: 'Pages',
    items: [
      {
        id: 'home',
        title: 'Home',
        hint: 'Your next steps',
        note: 'Current',
        icon: <House />,
      },
      {
        id: 'campaigns',
        title: 'Campaigns',
        hint: 'Write, schedule and send',
        icon: <Send />,
        shortcut: 'G C',
      },
      {
        id: 'contacts',
        title: 'Contacts',
        hint: 'People, lists and segments',
        keywords: 'audience',
        icon: <Users />,
        shortcut: 'G P',
      },
      { id: 'templates', title: 'Templates', hint: 'Designs to reuse', icon: <LayoutTemplate /> },
      {
        id: 'automations',
        title: 'Automations',
        hint: 'Emails that send themselves',
        icon: <Workflow />,
      },
      { id: 'results', title: 'Results', hint: 'Opens and clicks', icon: <ChartColumn /> },
      { id: 'domains', title: 'Domains', hint: 'Where you send from', icon: <Globe /> },
    ],
  },
  {
    heading: 'Actions',
    items: [
      { id: 'new-campaign', title: 'New campaign', icon: <Plus />, shortcut: 'C' },
      { id: 'new-segment', title: 'New segment', icon: <Filter /> },
      { id: 'import', title: 'Import contacts', icon: <Download /> },
      { id: 'key', title: 'Create API key', icon: <KeyRound /> },
      {
        id: 'invite',
        title: 'Invite a teammate',
        icon: <UserPlus />,
        blocked: 'Admins only',
      },
    ],
  },
];

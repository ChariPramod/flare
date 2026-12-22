import dynamic from 'next/dynamic';
import {
  AppWindow,
  ChartColumn,
  Component as Patterns,
  LayoutGrid,
  ListChecks,
  MessageSquare,
  MousePointerClick,
  PanelLeft,
  Spline,
  SwatchBook,
  Table2,
  TextCursorInput,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentType } from 'react';

export type Section = {
  id: string;
  title: string;
  description: string;
  Icon: LucideIcon;
  Component: ComponentType;
};

export const sections: Section[] = [
  {
    id: 'foundations',
    title: 'Foundations',
    description:
      'The colours, type, spacing, corners, shadows and icons everything else is made of.',
    Icon: SwatchBook,
    Component: dynamic(() => import('./foundations')),
  },
  {
    id: 'motion',
    title: 'Motion',
    description: 'Fast, with a reason, never in the way. Slow it down with the switch above.',
    Icon: Spline,
    Component: dynamic(() => import('./motion')),
  },
  {
    id: 'actions',
    title: 'Actions',
    description: 'Buttons, icon buttons and everything else you press.',
    Icon: MousePointerClick,
    Component: dynamic(() => import('./actions')),
  },
  {
    id: 'inputs',
    title: 'Inputs',
    description: 'Fields that receive text, numbers and dates.',
    Icon: TextCursorInput,
    Component: dynamic(() => import('./inputs')),
  },
  {
    id: 'selection',
    title: 'Selection',
    description: 'Ways to choose: checkboxes, switches, segments, tabs and menus.',
    Icon: ListChecks,
    Component: dynamic(() => import('./selection')),
  },
  {
    id: 'display',
    title: 'Display',
    description: 'Badges, people, cards and other pieces that only show something.',
    Icon: LayoutGrid,
    Component: dynamic(() => import('./display')),
  },
  {
    id: 'data',
    title: 'Data',
    description: 'Tables, lists and stat tiles.',
    Icon: Table2,
    Component: dynamic(() => import('./data')),
  },
  {
    id: 'charts',
    title: 'Charts',
    description: 'Lines, bars, rings and heat grids.',
    Icon: ChartColumn,
    Component: dynamic(() => import('./charts')),
  },
  {
    id: 'overlays',
    title: 'Overlays',
    description: 'Tooltips, menus, dialogs, drawers and the command palette.',
    Icon: AppWindow,
    Component: dynamic(() => import('./overlays')),
  },
  {
    id: 'feedback',
    title: 'Feedback',
    description: 'Toasts, banners, progress, loading and empty states.',
    Icon: MessageSquare,
    Component: dynamic(() => import('./feedback')),
  },
  {
    id: 'side-panel',
    title: 'Side panel',
    description: 'The panel, the icon rail and every kind of row inside them.',
    Icon: PanelLeft,
    Component: dynamic(() => import('./side-panel')),
  },
  {
    id: 'patterns',
    title: 'Patterns',
    description: 'Components put together the way the product uses them.',
    Icon: Patterns,
    Component: dynamic(() => import('./patterns')),
  },
];

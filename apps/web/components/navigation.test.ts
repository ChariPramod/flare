import { afterEach, expect, it, vi } from 'vitest';
import {
  developerGroups,
  landingPage,
  menuGroups,
  pageTitle,
  savedGroup,
  savedView,
  saveGroup,
  saveView,
  searchGroups,
} from './navigation';

const ids = (groups: ReturnType<typeof menuGroups>) =>
  groups.flatMap((group) => group.items.map(([id]) => id));
afterEach(() => vi.unstubAllGlobals());

it('keeps the campaign menu short and every page searchable once in both views', () => {
  expect(ids(menuGroups('campaigns'))).toHaveLength(12);
  expect(ids(menuGroups('developer'))).toHaveLength(30);
  const campaigns = ids(searchGroups('campaigns')),
    developer = ids(searchGroups('developer'));
  expect(new Set(campaigns).size).toBe(campaigns.length);
  expect([...campaigns].sort()).toEqual([...developer].sort());
  expect(campaigns).toHaveLength(31);
  expect(searchGroups('campaigns').find((group) => group.name === 'ACCOUNT')?.items).toHaveLength(
    2,
  );
  expect(developerGroups().map((group) => group.label)).toEqual([
    'Notifications',
    'Campaigns',
    'Email',
    'Monitoring',
    'Configuration',
  ]);
});
it('names pages for the view they are read in', () => {
  expect(pageTitle('campaigns', 'metrics')).toBe('Results');
  expect(pageTitle('developer', 'analytics')).toBe('Metrics');
  expect(pageTitle('campaigns', 'unknown')).toBe('Workspace');
  expect(landingPage('campaigns')).toBe('home');
  expect(landingPage('developer')).toBe('overview');
});
it('remembers the view per user and survives blocked storage', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  saveView('ada', 'developer');
  expect(savedView('ada')).toBe('developer');
  expect(savedView('max')).toBe('campaigns');
  vi.stubGlobal('localStorage', undefined);
  saveView('ada', 'developer');
  expect(savedView('ada')).toBe('campaigns');
});
it('opens the group of the page and remembers the last one picked', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  expect(savedGroup('ada', 'analytics')).toBe('MONITORING');
  expect(savedGroup('ada', 'home')).toBe('NOTIFICATIONS');
  saveGroup('ada', 'overview', 'EMAIL');
  expect(savedGroup('ada', 'overview')).toBe('EMAIL');
  expect(savedGroup('ada', 'home')).toBe('EMAIL');
  expect(savedGroup('ada', 'settings')).toBe('CONFIGURATION');
  expect(savedGroup('max', 'overview')).toBe('NOTIFICATIONS');
  saveGroup('ada', 'overview', 'GONE');
  expect(savedGroup('ada', 'overview')).toBe('NOTIFICATIONS');
  vi.stubGlobal('localStorage', undefined);
  expect(savedGroup('ada', 'logs')).toBe('MONITORING');
});

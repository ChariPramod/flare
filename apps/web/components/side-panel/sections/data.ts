'use client';
import { useQuery } from '@tanstack/react-query';
import { createContext, use } from 'react';
import { api } from '../../../lib/api';
import { dayStart, hourStart, type Definition, type Series } from './numbers';

export type Load = <T>(path: string, signal: AbortSignal) => Promise<T>;
export const PanelLoad = createContext<Load>((path, signal) =>
  api(path, 'GET', undefined, undefined, signal),
);

export function useQuiet<T>(path: string | undefined, seconds = 60) {
  const load = use(PanelLoad);
  return useQuery({
    queryKey: ['api', path ?? 'side-panel/off'],
    queryFn: ({ signal }) => load<T>(path!, signal),
    enabled: path !== undefined,
    refetchInterval: (query) => (query.state.error ? false : seconds * 1000),
    staleTime: (seconds * 1000) / 2,
    retry: false,
  });
}

function volumePath(start: Date, granularity: 'hourly' | 'daily') {
  return `platform/metrics/timeseries?${new URLSearchParams({
    start_date: start.toISOString(),
    granularity,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })}`;
}
export const useLastDay = () =>
  useQuiet<Series>(volumePath(hourStart(new Date(), 23), 'hourly'), 30);
export const useLastWeek = () => useQuiet<Series>(volumePath(dayStart(new Date(), 6), 'hourly'));
export const useDays = (start: Date) => useQuiet<Series>(volumePath(start, 'daily'));

export const health = {
  healthy: ['sage', 'Healthy'],
  watch: ['amber', 'Watch'],
  act: ['red', 'Needs action'],
} as const;
export const useDeliveryHealth = (on = true) =>
  useQuiet<{ status: keyof typeof health }>(
    on ? 'platform/health/deliverability?days=1' : undefined,
  );

export type Listed<T> = { data: T[]; has_more?: boolean };
export type TestEmail = { id: string; to: string[]; subject: string | null; created_at: string };
export const useTestInbox = () => useQuiet<Listed<TestEmail>>('platform/test-inbox?limit=25', 30);

const seenKey = (environmentId: string) => `flare-test-inbox-seen:${environmentId}`;
export function inboxSeen(environmentId: string) {
  try {
    return localStorage.getItem(seenKey(environmentId)) ?? '';
  } catch {
    return '';
  }
}
export function saveInboxSeen(environmentId: string, newest: string) {
  try {
    localStorage.setItem(seenKey(environmentId), newest);
  } catch {
    return;
  }
}

export type SuppressionSummary = { total: number; reasons: { reason: string; count: number }[] };
export const useSuppressions = () => useQuiet<SuppressionSummary>('suppressions/summary');
export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};
export type Webhook = { id: string; name: string; url: string; enabled: boolean };
export type AutomationRow = {
  id: string;
  identifier: string;
  name: string;
  enabled: boolean;
  runs?: number;
  definition: Definition;
};

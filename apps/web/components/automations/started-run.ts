'use client';

import { useApi } from '../../lib/api';
import { cursorSize, type CursorPage } from '../sending-list';
import { runsPath, type RunRow } from './run-text';

export type Arrived = { contact: string; at: number };

export function useStartedRun(automation: string, { contact, at }: Arrived) {
  const query = useApi<CursorPage<RunRow>>(`${runsPath(automation)}?limit=${cursorSize}`, 2000);
  return query.data?.data.find(
    (run) => run.contact.id === contact && Date.parse(run.created_at) >= at,
  );
}

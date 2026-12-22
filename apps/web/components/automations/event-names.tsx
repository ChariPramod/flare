'use client';

import { useApi } from '../../lib/api';
import type { CursorPage } from '../sending-list';
import { knownEvents, type EventDefinition } from './events';
import type { Automation } from './use-automation-draft';

export function EventNames({ id }: { id: string }) {
  const automations = useApi<Automation[]>('automations');
  const events = useApi<CursorPage<EventDefinition>>('platform/events?limit=100');
  return (
    <datalist id={id}>
      {knownEvents(events.data?.data ?? [], automations.data ?? []).map(({ name }) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

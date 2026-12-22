'use client';

import { useApi } from '../../lib/api';
import { addContactCall } from '../../lib/contact-request';
import { ApiRequestDialog } from '../api-request';
import type { CustomFieldRow } from '../custom-fields';
import type { CursorPage } from '../sending-list';
import { contactCreated, samplePayload, sendEventCall, type EventDefinition } from './events';
import type { Definition } from './sequence';

export function StartFromCode({
  definition,
  enabled,
  open,
  onOpenChange,
}: {
  definition: Definition;
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const events = useApi<CursorPage<EventDefinition>>('platform/events?limit=100');
  const custom = useApi<CustomFieldRow[]>('contact-properties');
  const { trigger } = definition;
  const schema = events.data?.data.find(({ name }) => name === trigger)?.schema;
  const paused = enabled ? '' : ' It is paused now, so turn it on first.';
  return (
    <ApiRequestDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Start it from code"
      description={
        trigger === contactCreated
          ? `It starts by itself for every contact you add. This request adds one.${paused}`
          : `Send this event when it happens in your app. Flare adds the contact if the address is new.${paused}`
      }
      call={
        trigger === contactCreated
          ? addContactCall(custom.data ?? [])
          : sendEventCall(trigger, samplePayload(schema, definition))
      }
    />
  );
}

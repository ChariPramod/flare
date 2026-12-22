import type { ApiCall } from '../../lib/request-code';
import type { Definition } from './sequence';

export type FieldType = 'string' | 'number' | 'boolean' | 'date';
export type EventSchema = Record<string, FieldType>;
export type EventDefinition = {
  id: string;
  name: string;
  schema: EventSchema | null;
  created_at: string;
  updated_at: string;
};
export type Listener = { id: string; name: string; enabled: boolean };
export type KnownEvent = {
  name: string;
  definition?: EventDefinition;
  starts: Listener[];
  continues: Listener[];
};
type Named = Listener & { definition: Definition };

export const contactCreated = 'contact.created';
export const fieldTypes: Record<FieldType, string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
};
const samples: Record<FieldType, unknown> = {
  string: 'text',
  number: 42,
  boolean: true,
  date: '2026-01-31',
};

const known: Record<string, unknown> = {
  amount: 12500,
  city: 'Abidjan',
  country: 'CI',
  currency: 'XOF',
  email: 'ada@example.com',
  name: 'Ada',
  order: '1042',
  order_id: '1042',
  plan: 'starter',
  url: 'https://example.com/orders/1042',
};
const sampleOf = (name: string, type: FieldType) =>
  typeof known[name] === type ? known[name] : samples[type];

export const eventHref = (event: string) =>
  `/automations?${new URLSearchParams({ view: 'events', event })}`;

export function knownEvents(definitions: EventDefinition[], automations: Named[]): KnownEvent[] {
  const events = new Map<string, KnownEvent>();
  const at = (name: string) => {
    const found = events.get(name) ?? { name, starts: [], continues: [] };
    events.set(name, found);
    return found;
  };
  at(contactCreated);
  for (const definition of definitions) at(definition.name).definition = definition;
  for (const { id, name, enabled, definition } of automations) {
    const listener = { id, name, enabled };
    if (definition.trigger) at(definition.trigger).starts.push(listener);
    const awaited = definition.steps.flatMap(({ type, event }) =>
      type === 'wait_for_event' && event ? [event] : [],
    );
    for (const event of new Set(awaited)) at(event).continues.push(listener);
  }
  return [...events.values()].sort((one, other) => one.name.localeCompare(other.name));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const pathOf = (value: unknown) =>
  isObject(value) && typeof value.var === 'string' && value.var.startsWith('event.')
    ? value.var.slice('event.'.length)
    : undefined;

function readUses(logic: unknown, found: Record<string, unknown>) {
  if (Array.isArray(logic)) {
    const path = logic.map(pathOf).find(Boolean);
    const literal = logic.find((item) => ['string', 'number', 'boolean'].includes(typeof item));
    if (path) found[path] ??= literal ?? 'text';
    logic.forEach((item) => readUses(item, found));
  } else if (isObject(logic)) {
    const path = pathOf(logic);
    if (path) found[path] ??= 'text';
    else Object.values(logic).forEach((item) => readUses(item, found));
  }
}

export function samplePayload(schema: EventSchema | null | undefined, definition?: Definition) {
  const used: Record<string, unknown> = {};
  definition?.steps.forEach(({ condition }) => readUses(condition, used));
  const flat = Object.entries(used).filter(([path]) => !path.includes('.'));
  return {
    ...Object.fromEntries(
      Object.entries(schema ?? {}).map(([name, type]) => [name, sampleOf(name, type)]),
    ),
    ...Object.fromEntries(flat),
  };
}

export function sendEventCall(event: string, payload: Record<string, unknown>): ApiCall {
  return {
    method: 'POST',
    path: '/events/send',
    idempotent: true,
    body: { event, email: 'ada@example.com', payload },
  };
}

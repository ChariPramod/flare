import type { Workflow } from '../../lib/api';
import { skipText } from './condition';

export type Step = Workflow['steps'][number];
export type StepKind = {
  type: string;
  name: string;
  description: string;
  group: 'Messages' | 'Flow';
};

export const stepKinds: StepKind[] = [
  { type: 'email', name: 'Email', description: 'Write to their inbox.', group: 'Messages' },
  {
    type: 'in_app',
    name: 'In-app',
    description: 'A note in the bell inside your product.',
    group: 'Messages',
  },
  { type: 'sms', name: 'SMS', description: 'A short text to their phone.', group: 'Messages' },
  { type: 'push', name: 'Push', description: 'A note on their phone screen.', group: 'Messages' },
  { type: 'chat', name: 'Chat', description: 'A message in Slack or a chat.', group: 'Messages' },
  { type: 'delay', name: 'Delay', description: 'Wait before the next step.', group: 'Flow' },
  {
    type: 'digest',
    name: 'Digest',
    description: 'Collect events and send them as one.',
    group: 'Flow',
  },
  {
    type: 'throttle',
    name: 'Throttle',
    description: 'Stop when somebody gets too many.',
    group: 'Flow',
  },
  {
    type: 'http_request',
    name: 'HTTP request',
    description: 'Call an address and use its answer.',
    group: 'Flow',
  },
];

const named = new Map([
  ...stepKinds.map((kind) => [kind.type, kind.name] as const),
  ['send_email', 'Email'],
  ['wait', 'Wait'],
  ['wait_for_event', 'Wait for an event'],
  ['condition', 'Condition'],
  ['webhook', 'Webhook'],
  ['add_to_segment', 'Add to a segment'],
  ['contact_update', 'Update the contact'],
  ['contact_delete', 'Delete the contact'],
  ['topic_update', 'Change a topic'],
  ['skip_repeats', 'Skip repeats'],
]);
export const kindName = (type: string) => named.get(type) ?? type.replaceAll('_', ' ');
export const isMessage = (type: string) =>
  ['email', 'in_app', 'sms', 'push', 'chat'].includes(type);

export const units = ['seconds', 'minutes', 'hours', 'days', 'weeks', 'months'] as const;

export function lengthText(amount: unknown, unit: unknown) {
  const count = Number(amount);
  const name = typeof unit === 'string' && unit ? unit : 'seconds';
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return `${count.toLocaleString('en-US')} ${count === 1 ? name.replace(/s$/, '') : name}`;
}

const line = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

export function stepSummary({ type, controlValues: values }: Step) {
  const length = lengthText(values.amount, values.unit);
  switch (type) {
    case 'email':
      return line(values.subject) || 'No subject yet';
    case 'delay':
      if (values.type === 'dynamic')
        return values.dynamicKey ? `Wait until ${line(values.dynamicKey)}` : 'No wait set yet';
      return length ? `Wait ${length}` : 'No wait set yet';
    case 'digest':
      return length ? `Collect events for ${length}` : 'No time set yet';
    case 'throttle': {
      const most = Number(values.threshold ?? 1);
      return length ? `At most ${most} every ${length.replace(/^1 /, '')}` : 'No limit set yet';
    }
    case 'http_request':
      return values.url ? `${line(values.method) || 'POST'} ${line(values.url)}` : 'No address yet';
    default:
      return line(values.subject ?? values.title) || line(values.body) || 'No message yet';
  }
}

export const stepCondition = (step: Step) => skipText(step.controlValues.skip);

const starts: Record<string, Record<string, unknown>> = {
  email: { subject: 'Hello {{subscriber.firstName}}', body: '<p>Welcome aboard.</p>' },
  in_app: { body: 'Welcome, {{subscriber.firstName}}!' },
  delay: { type: 'regular', amount: 1, unit: 'hours' },
  digest: { type: 'regular', amount: 1, unit: 'hours' },
  throttle: { type: 'fixed', amount: 1, unit: 'hours', threshold: 1 },
  http_request: { method: 'POST', url: '' },
};

const freshId = (type: string) => `${type}-${crypto.randomUUID().slice(0, 6)}`;

export const newStep = (type: string): Step => ({
  stepId: freshId(type),
  name: kindName(type),
  type,
  controlValues: { ...starts[type] },
});

export const copyOf = (step: Step): Step => ({
  ...structuredClone(step),
  stepId: freshId(step.type),
  name: `${step.name} copy`.slice(0, 120),
});

export function insertAt<Item>(items: Item[], index: number, item: Item) {
  return [...items.slice(0, index), item, ...items.slice(index)];
}

export function moveTo<Item>(items: Item[], from: number, to: number) {
  const rest = items.filter((_, index) => index !== from);
  return insertAt(rest, to, items[from]!);
}

type Schema = Record<string, unknown>;
const isSchema = (value: unknown): value is Schema =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export type Variable = { path: string; type?: string };

export function payloadVariables(schema: Schema, path = 'payload', depth = 0): Variable[] {
  const { properties } = schema;
  if (!isSchema(properties) || depth > 3) return [];
  return Object.entries(properties).flatMap(([name, property]) => {
    if (!isSchema(property)) return [];
    const here = `${path}.${name}`;
    const inner = payloadVariables(property, here, depth + 1);
    return inner.length
      ? inner
      : [{ path: here, type: typeof property.type === 'string' ? property.type : undefined }];
  });
}

export const personVariables: Variable[] = [
  { path: 'subscriber.firstName', type: 'string' },
  { path: 'subscriber.lastName', type: 'string' },
  { path: 'subscriber.email', type: 'string' },
  { path: 'subscriber.phone', type: 'string' },
  { path: 'subscriber.locale', type: 'string' },
  { path: 'subscriber.timezone', type: 'string' },
];

const samples: Record<string, unknown> = {
  string: 'example',
  number: 1,
  integer: 1,
  boolean: true,
  array: [],
  object: {},
};

export function samplePayload(schema: unknown, depth = 0): unknown {
  if (!isSchema(schema)) return null;
  if (schema.default !== undefined) return schema.default;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (isSchema(schema.properties) && depth < 5)
    return Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => [
        name,
        samplePayload(property, depth + 1),
      ]),
    );
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (depth === 0) return {};
  return samples[String(type)] ?? null;
}

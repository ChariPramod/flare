import type { ConnectionKind, Place } from '../../lib/connections';

export type Webhook = {
  id: string;
  name: string | null;
  endpoint: string;
  events: string[];
  status: 'enabled' | 'disabled';
  disabled_reason: string | null;
  header_names: string[];
  domain_ids?: string[];
  tags?: Record<string, string>;
  created_at: string;
};
export type WebhookHealth = {
  status: string;
  failing_since: string | null;
  attempts: number;
  success_rate: number | null;
  latency_ms: { p50: number | null; p95: number | null };
  last_success_at: string | null;
  last_error: {
    at: string;
    http_status_code: number | null;
    error: string | null;
    response: string | null;
  } | null;
  waiting: number;
  failed: number;
};
export type EventType = { type: string; description: string; sample: unknown };
export type HeaderRow = { name: string; value: string };

export const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);
export const webhookName = ({ name, endpoint }: Pick<Webhook, 'name' | 'endpoint'>) =>
  name || hostOf(endpoint);

export function shownEvents(events: string[]) {
  const two = events.slice(0, 2);
  const shown = two.join('').length > 20 ? two.slice(0, 1) : two;
  return { shown, more: events.length - shown.length };
}

export const groupOf = (type: string) => type.split('.')[0]!;
export const wholeGroup = (group: string) => `${group}.*`;

const covers = (pattern: string, type: string) =>
  pattern === '*' ||
  pattern === type ||
  (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));
export const isChosen = (events: string[], type: string) =>
  events.some((pattern) => covers(pattern, type));
export const groupIsWhole = (events: string[], group: string) =>
  events.includes('*') || events.includes(wholeGroup(group));

const withoutEverything = (events: string[], types: string[]) =>
  events.includes('*')
    ? [
        ...new Set([
          ...events.filter((pattern) => pattern !== '*'),
          ...types.map((type) => wholeGroup(groupOf(type))),
        ]),
      ]
    : events;

export function toggleGroup(events: string[], group: string, types: string[]) {
  const others = withoutEverything(events, types).filter((pattern) => groupOf(pattern) !== group);
  return groupIsWhole(events, group) ? others : [...others, wholeGroup(group)];
}

export function toggleEvent(events: string[], type: string, types: string[]) {
  if (!isChosen(events, type)) return [...events, type];
  const spread = withoutEverything(events, types);
  const kept = spread.filter((pattern) => !covers(pattern, type));
  const lost = types.filter(
    (other) => other !== type && isChosen(spread, other) && !isChosen(kept, other),
  );
  return [...kept, ...lost];
}

export const listenersOf = (webhooks: Webhook[], type: string) =>
  webhooks.filter(({ events }) => isChosen(events, type));

export const unknownEvents = (events: string[], types: string[]) =>
  events.filter((pattern) => !types.some((type) => covers(pattern, type)));

export function changesServer(before: string, after: string) {
  if (!URL.canParse(before) || !URL.canParse(after)) return false;
  return new URL(before).origin !== new URL(after).origin;
}

export function headerProblem({ name, value }: HeaderRow) {
  if (!name.trim() && !value.trim()) return undefined;
  if (!name.trim()) return 'Give this header a name';
  if (!value.trim()) return 'Enter the value, or remove this header';
  return undefined;
}

export const headersOf = (rows: HeaderRow[]) =>
  Object.fromEntries(
    rows.flatMap(({ name, value }) => (name.trim() ? [[name.trim(), value.trim()]] : [])),
  );

const kinds: Record<string, ConnectionKind> = {
  email: 'email',
  contact: 'contact',
  domain: 'domain',
  broadcast: 'broadcast',
  automation: 'automation-run',
  workflow: 'workflow-run',
  topic: 'audience-topic',
};
export function objectOf(payload: string): { kind: ConnectionKind; place: Place } | null {
  let event: { type?: unknown; data?: Record<string, unknown> };
  try {
    event = JSON.parse(payload);
  } catch {
    return null;
  }
  const { type, data } = event ?? {};
  if (typeof type !== 'string' || !data || /\.(deleted|receiving_failed)$/.test(type)) return null;
  if (type === 'suppression.added' || type === 'suppression.updated')
    return { kind: 'suppression', place: { id: String(data.id), name: String(data.email) } };
  const kind = type === 'email.received' ? 'inbound' : kinds[groupOf(type)];
  const id = kind === 'email' || kind === 'inbound' ? data.email_id : data.id;
  return kind && typeof id === 'string' ? { kind, place: { id } } : null;
}

export function explainAttempt(status: number | null) {
  if (status === null)
    return 'Flare could not reach your server, or got no answer within 15 seconds. Answer first, then do the work.';
  if (status < 300) return null;
  if (status < 400) return 'Flare does not follow redirects. Enter the final address.';
  if (status === 400)
    return 'Your server refused the content. Most often it checks the signature with an old secret, or after it changed the body.';
  if (status === 401 || status === 403)
    return 'Something in front of your server asks for a login. Let this address through, or add the header it wants.';
  if (status === 404 || status === 405)
    return 'Your server is up, but it takes no POST at this address. Check the path.';
  if (status === 429) return 'Your server gets more events than it takes. Flare tries again later.';
  if (status >= 500)
    return 'Your server failed while it handled the event. Look for the event ID in its own logs.';
  return 'Your server refused the event. The answer it gave is below.';
}

export const connectionKinds = [
  'email',
  'contact',
  'domain',
  'api-key',
  'webhook',
  'template',
  'broadcast',
  'automation',
  'workflow',
  'subscriber',
  'topic',
  'layout',
  'integration',
  'image',
  'inbox',
  'inbound',
  'suppression',
  'segment',
  'list',
  'audience-topic',
  'log',
] as const;
export type ObjectKind = (typeof connectionKinds)[number];
export type ConnectionKind =
  | ObjectKind
  | 'webhook-delivery'
  | 'automation-run'
  | 'workflow-run'
  | 'inbox-thread'
  | 'dmarc-report'
  | 'translation'
  | 'receiving-rule'
  | 'dead-letter'
  | 'person';

export type ConnectedObject = {
  kind: ObjectKind;
  id: string;
  name: string | null;
  status: string | null;
};
export type Connection = {
  kind: ConnectionKind;
  id: string | null;
  parent_id: string | null;
  name: string | null;
  status: string | null;
  at: string | null;
  count: number | null;
  more: boolean;
  filter: Record<string, string>;
};
export type Connections = { object: ConnectedObject; data: Connection[] };

export const kindNames: Record<ConnectionKind, [one: string, many: string]> = {
  email: ['Email', 'Emails'],
  contact: ['Contact', 'Contacts'],
  domain: ['Domain', 'Domains'],
  'api-key': ['API key', 'API keys'],
  webhook: ['Webhook', 'Webhooks'],
  template: ['Template', 'Templates'],
  broadcast: ['Campaign', 'Campaigns'],
  automation: ['Automation', 'Automations'],
  workflow: ['Workflow', 'Workflows'],
  subscriber: ['Subscriber', 'Subscribers'],
  topic: ['Topic', 'Topics'],
  layout: ['Layout', 'Layouts'],
  integration: ['Integration', 'Integrations'],
  image: ['Image', 'Images'],
  inbox: ['Inbox', 'Inboxes'],
  inbound: ['Received email', 'Received emails'],
  suppression: ['Suppression', 'Suppressions'],
  segment: ['Segment', 'Segments'],
  list: ['List', 'Lists'],
  'audience-topic': ['Topic', 'Topics'],
  log: ['API request', 'API requests'],
  'webhook-delivery': ['Webhook delivery', 'Webhook deliveries'],
  'automation-run': ['Automation run', 'Automation runs'],
  'workflow-run': ['Workflow run', 'Workflow runs'],
  'inbox-thread': ['Conversation', 'Conversations'],
  'dmarc-report': ['DMARC report', 'DMARC reports'],
  translation: ['Translation', 'Translations'],
  'receiving-rule': ['Receiving rule', 'Receiving rules'],
  'dead-letter': ['Dead letter', 'Dead letters'],
  person: ['Teammate', 'Teammates'],
};

const lists: Record<ConnectionKind, string> = {
  email: '/emails',
  contact: '/audience/contacts',
  domain: '/domains',
  'api-key': '/api-keys',
  webhook: '/webhooks',
  template: '/templates',
  broadcast: '/broadcasts',
  automation: '/automations',
  workflow: '/workflows',
  subscriber: '/subscribers',
  topic: '/topics',
  layout: '/layouts',
  integration: '/integrations',
  image: '/images',
  inbox: '/inboxes',
  inbound: '/inbound',
  suppression: '/suppressions',
  segment: '/audience/segments',
  list: '/audience/lists',
  'audience-topic': '/audience/topics',
  log: '/logs',
  'webhook-delivery': '/webhooks',
  'automation-run': '/automations',
  'workflow-run': '/activity',
  'inbox-thread': '/inboxes',
  'dmarc-report': '/domains',
  translation: '/translations',
  'receiving-rule': '/inbound',
  'dead-letter': '/dead-letters',
  person: '/team',
};

const nested = new Set<ConnectionKind>(['webhook-delivery', 'inbox-thread']);

export type Place = {
  id?: string | null;
  parent_id?: string | null;
  name?: string | null;
  filter?: Record<string, string>;
};

const withQuery = (path: string, query: Record<string, string | null | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  return params.size ? `${path}?${params}` : path;
};

export function hrefOf(
  kind: ConnectionKind,
  { id, parent_id: parent, name, filter = {} }: Place = {},
): string {
  const list = lists[kind];
  const safe = id ? encodeURIComponent(id) : '';
  const inside = parent ? `${list}/${encodeURIComponent(parent)}` : list;
  if (!safe) {
    if (kind === 'automation-run') return withQuery(inside, { tab: 'runs', ...filter });
    if (kind === 'dmarc-report') return `${inside}#dmarc`;
    return withQuery(nested.has(kind) ? inside : list, filter);
  }
  switch (kind) {
    case 'api-key':
      return withQuery(list, { key: id });
    case 'integration':
      return withQuery(list, { integration: id });
    case 'image':
      return withQuery(list, { image: id });
    case 'receiving-rule':
      return withQuery(list, { rule: id });
    case 'dead-letter':
      return withQuery(list, { item: id });
    case 'suppression':
      return withQuery(list, { address: name ?? id });
    case 'segment':
      return withQuery(lists.contact, { segment_id: id });
    case 'list':
      return withQuery(lists.contact, { list_id: id });
    case 'audience-topic':
      return withQuery(lists.contact, { topic_id: id });
    case 'translation':
      return withQuery(list, { workflow: parent, locale: id });
    case 'webhook-delivery':
      return withQuery(inside, { delivery: id });
    case 'automation-run':
      return `${list}/runs/${safe}`;
    case 'workflow-run':
      return withQuery(`${list}/${safe}`, { workflow: parent });
    case 'inbox-thread':
      return `${inside}/${safe}`;
    case 'dmarc-report':
      return `${inside}#dmarc`;
    case 'person':
      return list;
    default:
      return `${list}/${safe}`;
  }
}

export const filterKinds: Record<string, ObjectKind> = {
  domain_id: 'domain',
  api_key_id: 'api-key',
  template_id: 'template',
  broadcast_id: 'broadcast',
  automation_id: 'automation',
  contact_id: 'contact',
  segment_id: 'segment',
  list_id: 'list',
  topic_id: 'audience-topic',
  webhook_id: 'webhook',
  integration_id: 'integration',
  inbox_id: 'inbox',
};

export function connectedFilter(params: URLSearchParams, keys: readonly string[]) {
  const found: Record<string, string> = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value) found[key] = value;
  }
  return found;
}

const inSentence = (name: string) => (/^(API|DMARC) /.test(name) ? name : name.toLowerCase());

export function countText(
  { count, more }: Pick<Connection, 'count' | 'more'>,
  [one, many]: [string, string],
) {
  const number = (count ?? 0).toLocaleString('en-US');
  return `${number}${more ? '+' : ''} ${inSentence(count === 1 && !more ? one : many)}`;
}

export function splitConnections(data: Connection[]) {
  const isMissing = (item: Connection) => !item.id && !item.count;
  const present = data.filter((item) => !isMissing(item));
  const kinds = new Set(present.map((item) => item.kind));
  const missing = data.filter((item) => isMissing(item) && !kinds.has(item.kind));
  return {
    present,
    missing: missing.filter(
      (item, index) => missing.findIndex((other) => other.kind === item.kind) === index,
    ),
  };
}

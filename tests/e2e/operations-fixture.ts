import { randomBytes, randomUUID } from 'node:crypto';

type Row = Record<string, unknown>;
type Rows = Map<string, Row>;
type Answer = { body: unknown; status?: number };
type Log = Row & { id: string; method: string; endpoint: string; response_status: number };

export const webhookSecret = () => `whsec_${randomBytes(32).toString('base64')}`;
const id = (last: string) => `00000000-0000-4000-8000-000000000${last}`;
export const operationsIds = {
  webhook: id('0b1'),
  created: id('099'),
  refused: id('0c1'),
  unknown: id('0c2'),
  worked: id('0c3'),
  later: id('0c4'),
  secret: id('0c5'),
  domain: id('0d3'),
  template: id('0d4'),
  automation: id('0d1'),
  broadcast: id('0d2'),
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const list = (data: unknown[], has_more = false): Answer => ({
  body: { object: 'list', has_more, data },
});
const refuse = (status: number, name: string, message: string, hint?: string): Answer => ({
  status,
  body: { statusCode: status, name, message, ...(hint && { hint }) },
});
const notFound = (what: string) => refuse(404, 'not_found', `${what} not found`);

const eventTypes = (
  [
    ['email.queued', 'Flare accepted the email and will send it now.'],
    ['email.sent', 'Flare handed the email to the receiving server.'],
    ['email.delivered', 'The receiving server accepted the email.'],
    ['email.bounced', 'The receiving server refused the email for good.'],
    ['contact.created', 'A contact was added.'],
    ['contact.deleted', 'A contact was removed.'],
    ['webhook.test', 'A connection test sent from the dashboard.'],
  ] as const
).map(([type, description]) => ({
  type,
  description,
  sample: {
    id: id('0e1'),
    type,
    created_at: '2026-12-22T10:00:00.000Z',
    data: { subject: 'Sending this example' },
  },
}));

const groups: Record<string, Row> = {
  domain: { domain_id: operationsIds.domain, domain_name: 'mail.acme.test' },
  template: { template_id: operationsIds.template, template_name: 'Order receipt' },
};
const sent = {
  sent: 120,
  delivered: 114,
  bounced: 6,
  complained: 0,
  unique_opened: 57,
  unique_clicked: 12,
};

const session = { api_key: null, user_agent: 'Mozilla/5.0', query: {} };
const key = { api_key: { id: id('0f1'), name: 'Production key' }, user_agent: 'acme-orders/2.1' };
const unstored = {
  from: 'Acme <hello@mail.acme.test>',
  to: ['ada@acme.test'],
  html: '[NOT STORED: 12 characters]',
};
const initialLogs = (): Log[] => [
  {
    ...session,
    id: operationsIds.created,
    method: 'POST',
    endpoint: '/v1/webhooks',
    response_status: 201,
    request_body: { name: 'Production receiver' },
    response_body: { secret: '[REDACTED]' },
  },
  {
    ...key,
    id: operationsIds.refused,
    method: 'POST',
    endpoint: '/emails',
    response_status: 422,
    query: {},
    request_body: unstored,
    response_body: {
      statusCode: 422,
      name: 'missing_required_field',
      message: 'Missing `subject` field.',
    },
  },
  {
    ...key,
    id: operationsIds.unknown,
    method: 'POST',
    endpoint: '/contacts',
    response_status: 500,
    query: {},
    request_body: { email: 'ada@acme.test' },
    response_body: { statusCode: 500, name: 'internal_server_error', message: 'Try again.' },
  },
  {
    ...key,
    id: operationsIds.worked,
    method: 'POST',
    endpoint: '/broadcasts',
    response_status: 429,
    query: {},
    request_body: { name: 'Spring offer' },
    response_body: { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests.' },
  },
  {
    ...key,
    id: operationsIds.later,
    method: 'POST',
    endpoint: '/broadcasts',
    response_status: 201,
    query: {},
    request_body: { name: 'Spring offer' },
    response_body: { id: operationsIds.broadcast },
  },
  {
    ...session,
    id: operationsIds.secret,
    method: 'GET',
    endpoint: '/invitations/{token}',
    response_status: 404,
    request_body: null,
    response_body: { statusCode: 404, name: 'not_found', message: 'Invitation not found' },
  },
];
const missingOf: Record<string, string[]> = {
  [operationsIds.refused]: ['html'],
  [operationsIds.secret]: ['path'],
};

let logs: Log[];
let headers: Map<string, string[]>;
export function resetOperationsFixture() {
  logs = initialLogs();
  headers = new Map();
}
resetOperationsFixture();

const errorGroups = () =>
  logs
    .filter(({ response_status }) => response_status >= 400)
    .map((log, index) => {
      const { name, message } = log.response_body as { name: string; message: string };
      return {
        method: log.method,
        endpoint: log.endpoint,
        response_status: log.response_status,
        name,
        count: 40 - index * 9,
        first_at: ago(2000 + index),
        last_at: ago(5 + index),
        example: { log_id: log.id, message },
      };
    });

function logAnswer(method: string, path: string, body: Row): Answer {
  if (path === '/logs/errors') return list(errorGroups());
  const [, , logId, action] = path.split('/');
  const log = logs.find((item) => item.id === logId);
  if (!log) return notFound('Log');
  if (!action) return { body: { object: 'log', latency_ms: 9, created_at: ago(5), ...log } };
  const missing = missingOf[log.id] ?? [];
  if (action === 'curl')
    return {
      body: {
        object: 'log_curl',
        id: log.id,
        curl: `curl -X ${log.method} 'https://api.acme.test${log.endpoint}' \\\n  -H "Authorization: Bearer $FLARE_API_KEY"`,
        missing,
        warning: null,
      },
    };
  if (action !== 'replay' || method !== 'POST') return notFound('Log');
  if (log.id === operationsIds.unknown && !body.new_idempotency_key)
    return refuse(
      409,
      'outcome_unknown',
      'The server failed and the request had no `Idempotency-Key`, so it may have worked in part.',
    );
  if (log.id === operationsIds.worked && !body.new_idempotency_key)
    return refuse(
      409,
      'already_succeeded',
      `This request already worked on a later try, see log \`${operationsIds.later}\`.`,
    );
  const request_body = { ...(log.request_body as Row), ...(body.body as Row | undefined) };
  const works = log.endpoint !== '/emails' || Boolean(request_body.subject);
  const next: Log = {
    ...log,
    id: randomUUID(),
    request_body,
    response_status: works ? 200 : 422,
    response_body: works ? { id: randomUUID() } : log.response_body,
  };
  logs = [next, ...logs];
  return {
    body: {
      object: 'log_replay',
      log_id: next.id,
      succeeded: works,
      response_status: next.response_status,
      response: next.response_body,
    },
  };
}

function webhookOf(row: Row): Row {
  return {
    object: 'webhook',
    id: row.id,
    name: row.name ?? null,
    endpoint: row.url,
    events: row.events ?? ['email.*'],
    status: row.enabled === false || row.disabled_reason ? 'disabled' : 'enabled',
    disabled_reason: row.disabled_reason ?? null,
    header_names: headers.get(String(row.id)) ?? [],
    domain_ids: [],
    tags: {},
    created_at: row.created_at ?? ago(4000),
  };
}
function store(row: Row, body: Row) {
  if (body.name !== undefined) row.name = body.name;
  if (body.endpoint !== undefined) row.url = body.endpoint;
  if (body.events !== undefined) row.events = body.events;
  if (body.status !== undefined) {
    row.enabled = body.status === 'enabled';
    if (row.enabled) row.disabled_reason = null;
  }
  if (body.headers !== undefined) headers.set(String(row.id), Object.keys(body.headers as Row));
}
const healthOf = (row: Row) => ({
  object: 'webhook_health',
  webhook_id: row.id,
  status: row.enabled === false ? 'disabled' : 'idle',
  disabled_reason: row.disabled_reason ?? null,
  failing_since: null,
  window_hours: 24,
  attempts: 0,
  success_rate: null,
  latency_ms: { p50: null, p95: null },
  last_success_at: null,
  last_error: null,
  waiting: 0,
  failed: 0,
});
const originOf = (url: unknown) => new URL(String(url)).origin;

function webhookAnswer(
  method: string,
  path: string,
  body: Row,
  endpoints: Rows,
  deliveries: Rows,
): Answer {
  if (path === '/webhooks/event-types') return list(eventTypes);
  if (path === '/webhooks' && method === 'GET') return list([...endpoints.values()].map(webhookOf));
  if (path === '/webhooks' && method === 'POST') {
    const row: Row = { id: randomUUID(), disabled_reason: null, created_at: ago(0) };
    store(row, body);
    endpoints.set(String(row.id), row);
    return { status: 201, body: { ...webhookOf(row), signing_secret: webhookSecret() } };
  }
  const [, , webhookId, action] = path.split('/');
  const row = endpoints.get(webhookId!);
  if (!row) return notFound('Webhook');
  if (!action && method === 'PATCH') {
    const stored = headers.get(webhookId!)?.length;
    if (stored && body.endpoint && !body.headers && originOf(body.endpoint) !== originOf(row.url))
      return refuse(422, 'validation_error', 'Send `headers` again for another server.');
    store(row, body);
    return { body: webhookOf(row) };
  }
  if (action === 'test') {
    const event_id = randomUUID();
    const delivery = randomUUID();
    const started_at = ago(0);
    deliveries.set(delivery, {
      id: delivery,
      endpoint_id: row.id,
      endpoint_name: row.name,
      event_id,
      type: body.type,
      status: 'delivered',
      attempts: 1,
      replays: 0,
      created_at: started_at,
      payload: JSON.stringify({ id: event_id, type: body.type, data: { message: 'Fixture' } }),
      history: [
        {
          ordinal: 1,
          url: row.url,
          status_code: 204,
          response_excerpt: '',
          latency_ms: 12,
          started_at,
        },
      ],
    });
    return {
      body: {
        object: 'webhook_test',
        delivered: true,
        http_status_code: 204,
        response: null,
        error: null,
        latency_ms: 12,
      },
    };
  }
  if (action === 'resume') {
    row.enabled = true;
    row.disabled_reason = null;
    const queued = body.replay_missed ? 10000 : 0;
    return {
      body: {
        object: 'webhook',
        id: row.id,
        status: 'enabled',
        queued,
        has_more: queued > 0,
        next_from: queued ? '2026-12-19T08:00:00.000Z' : null,
      },
    };
  }
  if (action === 'health') return { body: healthOf(row) };
  if (action === 'replay')
    return { body: { object: 'webhook_replay', queued: 250, has_more: false, next_from: null } };
  return { body: webhookOf(row) };
}

export function operationsFixture({
  method,
  path,
  params,
  body,
  viewer,
  endpoints,
  deliveries,
}: {
  method: string;
  path: string;
  params: URLSearchParams;
  body: Row;
  viewer: boolean;
  endpoints: Rows;
  deliveries: Rows;
}): Answer | undefined {
  if (path === '/fixtures/paused-webhook') {
    endpoints.set(operationsIds.webhook, {
      id: operationsIds.webhook,
      name: 'Order service',
      url: 'https://orders.acme.test/hooks',
      events: ['email.*'],
      enabled: false,
      disabled_reason:
        'Flare turned this webhook off because every delivery has failed since 2026-12-17 08:12 UTC.',
      created_at: ago(9000),
    });
    headers.set(operationsIds.webhook, ['x-gateway-key']);
    return { body: { id: operationsIds.webhook } };
  }
  const compared = path === '/metrics/breakdown' && groups[params.get('by') ?? ''];
  if (compared) return list([{ ...compared, ...sent }]);
  const webhooks = path === '/webhooks' || path.startsWith('/webhooks/');
  if (!webhooks && !path.startsWith('/logs/')) return undefined;
  if (viewer && method !== 'GET')
    return refuse(403, 'invalid_access', 'Your role can read but not change this.');
  return webhooks
    ? webhookAnswer(method, path, body, endpoints, deliveries)
    : logAnswer(method, path, body);
}

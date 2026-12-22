import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fixtureUrl } from './origins.js';

type Row = Record<string, unknown>;
type Reply = [value: unknown, status?: number];
type Message = Row & { id: string; read: boolean; archived: boolean; created_at: string };

const reader = 'browser-inbox-reader';
const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const message = (part: Row = {}): Message => ({
  id: randomUUID(),
  workflow_id: 'fixture-workflow',
  subject: 'Fixture notification',
  body: 'A fixture message.',
  avatar: null,
  redirect: null,
  primary_action: null,
  secondary_action: null,
  tags: [],
  severity: 'none',
  read: false,
  archived: false,
  created_at: at(0),
  ...part,
});
type Membership = { context: Row; condition: unknown };
type Person = Row & { id: string; subscriber_id: string; preferences: { global?: Row } };

const blank = () => ({
  messages: [] as Message[],
  streams: new Set<ServerResponse>(),
  tokens: new Set<string>(),
  issued: 0,
  opened: 0,
  closed: 0,
  reads: 0,
  writes: 0,
  streaming: true,
  failing: false,
  held: undefined as (() => void) | undefined,
  holding: false,
  preferences: { global: {} as Record<string, boolean>, workflows: {} as Record<string, Row> },
  people: new Map<string, Person>(),
  topics: new Map<string, Row & { key: string; members: Map<string, Membership[]> }>(),
  integrations: new Map<string, Row>(),
});
let state = blank();
const person = (id: string, fields: Row = {}): Person => ({
  object: 'subscriber',
  id: randomUUID(),
  subscriber_id: id,
  first_name: null,
  last_name: null,
  email: null,
  phone: null,
  avatar: null,
  locale: null,
  timezone: null,
  data: {},
  preferences: {},
  created_at: at(60),
  updated_at: at(60),
  ...fields,
});
const withProfile = ({ first_name, last_name, email, phone, data, ...row }: Person) => ({
  id: row.id,
  subscriber_id: row.subscriber_id,
  profile: {
    subscriberId: row.subscriber_id,
    firstName: first_name,
    lastName: last_name,
    email,
    phone,
    data,
  },
  preferences: row.preferences,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

export function resetWorkflowFixture() {
  for (const stream of state.streams) stream.end();
  state.held?.();
  state = blank();
  state.people.set(reader, person(reader, { first_name: 'Fixture', email: 'reader@example.test' }));
}

const unread = () => state.messages.filter(({ read, archived }) => !read && !archived).length;
const tell = (stream: ServerResponse, event: string, data: unknown, id?: string) =>
  stream.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const tellAll = (item?: Message) => {
  for (const stream of state.streams) {
    if (item) tell(stream, 'notification', item, item.id);
    tell(stream, 'unread_count', { unread: unread() });
  }
};
const statuses: Record<string, (item: Message) => boolean> = {
  active: ({ archived }) => !archived,
  unread: ({ read, archived }) => !read && !archived,
  archived: ({ archived }) => archived,
  all: () => true,
};
const inboxPreferences = () => ({
  global: state.preferences.global,
  workflows: [
    {
      workflow_id: 'fixture-workflow',
      name: 'Fixture workflow',
      channels: {
        in_app: true,
        email: true,
        ...state.preferences.global,
        ...state.preferences.workflows['fixture-workflow'],
      },
    },
  ],
});

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8');
  return (text ? JSON.parse(text) : {}) as Row;
}

function control(body: Row): Reply {
  if (body.messages) state.messages = (body.messages as Row[]).map(message);
  if (body.arrive) {
    const item = message(body.arrive as Row);
    state.messages.unshift(item);
    tellAll(item);
  }
  if (body.expire) {
    state.tokens.clear();
    for (const stream of state.streams) stream.end();
  }
  if (body.streaming !== undefined) {
    state.streaming = Boolean(body.streaming);
    if (!state.streaming) for (const stream of state.streams) stream.end();
  }
  if (body.failing !== undefined) state.failing = Boolean(body.failing);
  if (body.hold) state.holding = true;
  if (body.release) state.held?.();
  const { issued, opened, closed, reads, writes, held } = state;
  return [
    { issued, opened, closed, reads, writes, open: state.streams.size, waiting: Boolean(held) },
  ];
}

async function inbox(req: IncomingMessage, res: ServerResponse, url: URL): Promise<Reply | void> {
  if (!state.tokens.has(req.headers.authorization?.replace(/^Bearer /, '') ?? ''))
    return [{ message: 'Fixture token detail' }, 401];
  const [, , section, id, action, kind] = url.pathname.split('/');
  if (section === 'stream') {
    if (!state.streaming) return [{ message: 'The stream is closed' }, 503];
    const mine = state;
    mine.opened++;
    mine.streams.add(res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    tell(res, 'unread_count', { unread: unread() });
    res.on('close', () => {
      mine.closed++;
      mine.streams.delete(res);
    });
    return;
  }
  if (state.failing) return [{ message: 'The inbox is not available right now.' }, 503];
  if (req.method !== 'GET') state.writes++;
  if (section === 'unread-count') return [{ unread: unread() }];
  if (section === 'preferences') {
    if (req.method === 'PATCH') {
      const { workflow_id, channels } = await readBody(req);
      if (workflow_id)
        state.preferences.workflows[String(workflow_id)] = {
          ...state.preferences.workflows[String(workflow_id)],
          ...(channels as Row),
        };
      else Object.assign(state.preferences.global, channels);
    }
    return [inboxPreferences()];
  }
  if (section !== 'notifications') return [{ message: 'Not found' }, 404];
  if (!id) {
    state.reads++;
    if (state.holding) {
      state.holding = false;
      await new Promise<void>((resolve) => {
        state.held = resolve;
      });
      state.held = undefined;
      return [{ message: 'Retired fixture response' }, 401];
    }
    const fits = state.messages.filter(statuses[url.searchParams.get('status') ?? 'active']!);
    const after = fits.findIndex((item) => item.id === url.searchParams.get('after')) + 1;
    const limit = Number(url.searchParams.get('limit') ?? 20);
    return [
      {
        object: 'list',
        has_more: fits.length > after + limit,
        data: fits.slice(after, after + limit),
      },
    ];
  }
  if (id === 'read') {
    for (const item of state.messages) item.read = true;
    tellAll();
    return [{ updated: state.messages.length }];
  }
  const item = state.messages.find((row) => row.id === id);
  if (!item) return [{ message: 'Not found' }, 404];
  if (action === 'actions') {
    Object.assign(item[`${kind}_action`] as Row, { completed_at: at(0) });
    item.read = true;
  } else Object.assign(item, await readBody(req));
  tellAll(item);
  return [item];
}

export async function inboxFixture(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, fixtureUrl);
  const controls = url.pathname === '/fixtures/inbox';
  if (!controls && !url.pathname.startsWith('/inbox/')) return false;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type,last-event-id');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return true;
  }
  const answer = controls ? control(await readBody(req)) : await inbox(req, res, url);
  if (answer && !res.writableEnded && !res.destroyed)
    res
      .writeHead(answer[1] ?? 200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(answer[0]));
  return true;
}

const step = (part: Row) => ({
  started_at: at(2),
  completed_at: at(2),
  resumes_at: null,
  output: null,
  error: null,
  email_id: null,
  ...part,
});
type Trigger = Row & {
  id: string;
  workflow_id: string;
  transaction_id: string;
  status: string;
  payload?: { payload?: Row };
};

type Run = Row & {
  id: string;
  workflow_id: string;
  subscriber_id: string;
  transaction_id: string;
  status: string;
  steps: Row[];
};

function runsOf(trigger: Trigger): Run[] {
  const run = {
    object: 'workflow_run',
    id: trigger.id,
    workflow_id: trigger.workflow_id,
    subscriber_id: reader,
    transaction_id: trigger.transaction_id,
    status: 'completed',
    status_reason: null,
    error: null,
    next_step_at: null,
    created_at: trigger.created_at,
    completed_at: trigger.updated_at,
    payload: trigger.payload?.payload ?? {},
    trigger_id: trigger.id,
    log_id: null,
    overrides: {},
    context: {},
    merged_into: null,
    steps: [step({ id: 'email', name: 'Email', type: 'email', status: 'completed' })],
  };
  if (trigger.status === 'queued') return [];
  if (trigger.status === 'canceled')
    return [{ ...run, status: 'cancelled', status_reason: 'cancelled' }];
  const progress = trigger.progress as string | undefined;
  if (progress === 'not_found') return [];
  if (progress === 'pending')
    return [
      {
        ...run,
        status: 'running',
        completed_at: null,
        next_step_at: at(-60 * 24),
        steps: [
          step({ id: 'inbox', name: 'First message', type: 'in_app', status: 'completed' }),
          step({
            id: 'wait',
            name: 'Wait two days',
            type: 'delay',
            status: 'waiting',
            completed_at: null,
            resumes_at: at(-60 * 24),
          }),
          step({
            id: 'last',
            name: 'Last call',
            type: 'email',
            status: 'pending',
            started_at: null,
          }),
        ],
      },
    ];
  if (progress === 'failed')
    return [
      {
        ...run,
        status: 'failed',
        status_reason: 'integration_missing',
        error: 'This environment has no active sms integration for this message.',
        steps: [
          step({
            id: 'email',
            name: 'Welcome email',
            type: 'email',
            status: 'completed',
            email_id: 'e1',
          }),
          step({
            id: 'inbox',
            name: 'Inbox note',
            type: 'in_app',
            status: 'skipped',
            output: { reason: 'preference' },
          }),
          step({
            id: 'text',
            name: 'Text message',
            type: 'sms',
            status: 'failed',
            error: {
              code: 'integration_missing',
              message: 'This environment has no active sms integration for this message.',
            },
          }),
        ],
      },
    ];
  return [run];
}

const catalog = {
  channels: {
    chat: [{ id: 'slack', name: 'Slack', credentials: [], optional: ['webhookUrl'] }],
    email: [{ id: 'smtp', name: 'Flare SMTP relay' }],
    in_app: [{ id: 'flare', name: 'Flare Inbox', credentials: [] }],
    push: [
      {
        id: 'apns',
        name: 'Apple Push',
        credentials: ['privateKey', 'keyId', 'teamId', 'bundleId'],
        optional: ['sandbox'],
      },
    ],
    sms: [
      {
        id: 'twilio',
        name: 'Twilio',
        credentials: ['accountSid', 'token', 'from'],
        optional: [],
      },
    ],
  },
};

const runFilters = [
  'status',
  'subscriber_id',
  'transaction_id',
  'workflow_id',
  'topic',
  'integration',
];
const filterRuns = (runs: Run[], query: URLSearchParams) =>
  runs.filter(
    (row) =>
      runFilters.every((name) => !query.get(name) || query.get(name) === row[name]) &&
      (!query.get('channel') || row.steps.some(({ type }) => type === query.get('channel'))),
  );

function healthOf(triggers: Trigger[]) {
  const rows = new Map<
    string,
    { runs: number; completed: number; failed: number; running: number }
  >();
  const last = new Map<string, unknown>();
  for (const run of triggers.flatMap(runsOf)) {
    const row = rows.get(run.workflow_id) ?? { runs: 0, completed: 0, failed: 0, running: 0 };
    row.runs++;
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'running')
      row[run.status]++;
    rows.set(run.workflow_id, row);
    last.set(run.workflow_id, run.created_at);
  }
  return [...rows].map(([workflow_id, row]) => ({
    workflow_id,
    ...row,
    last_run_at: last.get(workflow_id),
  }));
}

const refuse = (text: string, status = 422, hint?: string): Reply => [
  { statusCode: status, name: 'validation_error', message: text, ...(hint && { hint }) },
  status,
];
const missing = (text: string): Reply => [
  { statusCode: 404, name: 'not_found', message: text },
  404,
];

function peoplePage(rows: Person[], query: URLSearchParams): Reply {
  const word = (query.get('search') ?? '').toLowerCase();
  const off = query.get('turned_off');
  const topic = query.get('topic');
  const fits = rows.filter(
    ({ subscriber_id, first_name, last_name, email, phone, preferences }) =>
      [subscriber_id, first_name, last_name, email, phone].some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(word),
      ) &&
      (!off || preferences.global?.[off] === false) &&
      (!topic || state.topics.get(topic)?.members.has(subscriber_id)),
  );
  const limit = Number(query.get('limit') ?? 20);
  const place = (name: string) => fits.findIndex(({ id }) => id === query.get(name));
  const start = query.get('before') ? Math.max(place('before') - limit, 0) : place('after') + 1;
  const end = query.get('before') ? place('before') : start + limit;
  return [
    {
      object: 'list',
      has_more: query.get('before') ? start > 0 : fits.length > end,
      data: fits.slice(start, end),
      total: fits.length,
    },
  ];
}

const topicsOf = (id: string) => ({
  object: 'list',
  has_more: false,
  data: [...state.topics.values()]
    .filter(({ members }) => members.has(id))
    .map(({ members, ...row }) => ({ ...row, subscriptions: members.get(id) })),
});

function changeMember(members: Map<string, Membership[]>, row: Row, index: number) {
  const id = String(row.subscriber_id);
  const { action = 'add', context = {}, condition = null } = row;
  if (action === 'add' && !state.people.has(id))
    return {
      index,
      subscriber_id: id,
      status: 'failed',
      error: {
        name: 'validation_error',
        message: `There is no subscriber \`${id}\`.`,
        hint: 'Create it first with `POST /subscribers/batch`.',
      },
    };
  const before = members.get(id) ?? [];
  const others = before.filter((one) => JSON.stringify(one.context) !== JSON.stringify(context));
  const next = action === 'add' ? [...others, { context: context as Row, condition }] : others;
  if (next.length) members.set(id, next);
  else members.delete(id);
  const known = others.length < before.length;
  return {
    index,
    subscriber_id: id,
    status: action === 'remove' ? 'removed' : known ? 'updated' : 'added',
  };
}

const integrationView = ({ is_primary, conditions, credentials, ...row }: Row) => ({
  object: 'integration',
  ...row,
  primary: is_primary,
  condition: conditions,
  credentials: Object.keys(credentials as Row),
});

function trialOf(row: Row, to: string): Reply {
  const about = {
    object: 'integration_test',
    integration_id: row.id,
    provider: row.provider,
    channel: row.channel,
    message_id: null,
    email_id: null,
    response: null,
    error: null,
  };
  if (row.channel === 'in_app') return refuse('The in-app inbox has no provider to test.');
  if (row.channel === 'sms' && !/^\+[1-9]\d{6,14}$/.test(to))
    return refuse(
      'The `to` must be a phone number in the international format (E.164) for an SMS integration.',
      422,
      'Use `+`, the country code and the number, without spaces, such as `+2250102030405`.',
    );
  if (row.channel === 'email') return [{ ...about, status: 'queued', email_id: randomUUID() }];
  if ((row.credentials as Row).token === 'good-token')
    return [
      {
        ...about,
        status: 'accepted',
        message_id: 'SM-fixture',
        response: { status: 201, body: { sid: 'SM-fixture', status: 'queued' }, duration_ms: 120 },
      },
    ];
  return [
    {
      ...about,
      status: 'failed',
      response: { status: 401, body: { code: 20003, message: 'Authenticate' }, duration_ms: 182 },
      error: {
        code: 'provider_refused',
        message: `${String(row.provider)} refused the message with status 401.`,
      },
    },
  ];
}

function rootFixture(
  method: string,
  [section, id, part, action]: string[],
  query: URLSearchParams,
  body: Row,
  triggers: Trigger[],
): Reply | undefined {
  if (section === 'subscribers') {
    if (id === 'batch' && method === 'POST') {
      const data = (body.subscribers as Row[]).map(({ subscriber_id, ...fields }, index) => {
        const key = String(subscriber_id);
        if (!String(fields.email ?? '@').includes('@'))
          return {
            index,
            subscriber_id: key,
            status: 'failed',
            error: { name: 'validation_error', message: 'The email address is not valid.' },
          };
        const before = state.people.get(key);
        state.people.set(key, before ? { ...before, ...fields } : person(key, fields));
        return { index, subscriber_id: key, status: before ? 'updated' : 'created' };
      });
      return [{ object: 'list', data }];
    }
    if (!id) return peoplePage([...state.people.values()], query);
    const found = state.people.get(id);
    if (!found) return missing('Subscriber not found');
    const runs = id === reader ? triggers.flatMap(runsOf) : [];
    if (part === 'topics') return [topicsOf(id)];
    if (part === 'runs')
      return [
        {
          object: 'list',
          has_more: false,
          data: runs.filter(({ status }) => !query.get('status') || query.get('status') === status),
        },
      ];
    if (method === 'DELETE') {
      state.people.delete(id);
      for (const { members } of state.topics.values()) members.delete(id);
      return [{ object: 'subscriber', id: found.id, subscriber_id: id, deleted: true }];
    }
    if (method === 'PATCH') {
      const { data, ...fields } = body;
      const merged = { ...(data === null ? {} : (found.data as Row)), ...(data as Row | null) };
      Object.assign(found, fields, {
        data: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null)),
      });
      return [found];
    }
    return [{ ...found, unread_count: unread(), last_run: runs[0] ?? null, topics: topicsOf(id) }];
  }
  if (section === 'topics' && id && part === 'subscribers') {
    const topic = state.topics.get(id);
    if (!topic) return missing('Topic not found');
    if (action === 'batch')
      return [
        {
          object: 'list',
          data: (body.subscribers as Row[]).map((row, index) =>
            changeMember(topic.members, row, index),
          ),
        },
      ];
    const [page] = peoplePage(
      [...state.people.values()].filter(({ subscriber_id }) => topic.members.has(subscriber_id)),
      query,
    ) as [Row & { data: Person[] }];
    return [
      {
        ...page,
        data: page.data.map((row) => ({
          ...row,
          subscriptions: topic.members.get(row.subscriber_id),
        })),
      },
    ];
  }
  if (section === 'workflow-topics' && !id) {
    const word = (query.get('search') ?? '').toLowerCase();
    const found = [...state.topics.values()]
      .reverse()
      .filter(({ key, name }) => `${key} ${String(name)}`.toLowerCase().includes(word));
    const start = found.findIndex((row) => row.id === query.get('after')) + 1;
    const end = start + Number(query.get('limit') ?? 20);
    return [
      {
        object: 'list',
        has_more: found.length > end,
        data: found
          .slice(start, end)
          .map(({ members, ...row }) => ({ ...row, subscribers: members.size })),
        ...(query.get('include') === 'total' && { total: found.length }),
      },
    ];
  }
  if (section === 'workflow-topics' && id) {
    const topic = state.topics.get(id);
    if (!topic) return missing('Topic not found');
    if (method === 'DELETE') {
      state.topics.delete(id);
      return [{ object: 'workflow_topic', id: topic.id, key: id, deleted: true }];
    }
    topic.name = body.name;
    const { members: _, ...row } = topic;
    return [{ object: 'workflow_topic', ...row }];
  }
  if (section === 'integrations' && id) {
    const row = state.integrations.get(id);
    if (!row) return missing('Integration not found');
    if (part === 'test') return trialOf(row, String(body.to));
    const { credentials, condition, primary, ...fields } = body;
    if ((primary ?? row.is_primary) && !(fields.active ?? row.active))
      return refuse('An integration that is not active can not be primary.');
    Object.assign(row, fields, {
      ...(condition !== undefined && { conditions: condition }),
      ...(primary !== undefined && { is_primary: primary }),
      credentials: Object.fromEntries(
        Object.entries({ ...(row.credentials as Row), ...(credentials as Row | undefined) }).filter(
          ([, value]) => value !== null,
        ),
      ),
    });
    return [integrationView(row)];
  }
  return undefined;
}

export function workflowFixture(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Row,
  triggers: Trigger[],
): Reply | undefined {
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const [section, id, part, run, action] = parts;
  if (path === '/workflows/runs')
    return [{ object: 'list', has_more: false, data: filterRuns(triggers.flatMap(runsOf), query) }];
  if (path === '/workflows/health') return [{ data: healthOf(triggers) }];
  if (section === 'workflows' && part === 'runs') {
    const mine = triggers.filter(({ workflow_id }) => workflow_id === id);
    if (mine.some(({ progress }) => progress === 'unavailable'))
      return [{ message: 'The runs are not available right now.' }, 503];
    const runs = mine.flatMap(runsOf);
    if (run) {
      const found = runs.find((row) => row.id === run);
      const trigger = mine.find((row) => row.id === run);
      if (!found || !trigger) return [{ message: 'Not found' }, 404];
      if (action === 'retry') trigger.progress = undefined;
      return [found];
    }
    return [{ object: 'list', has_more: false, data: filterRuns(runs, query) }];
  }
  if (path.startsWith('/')) return rootFixture(method, parts, query, body, triggers);
  if (section === 'subscribers') {
    if (!id) return [{ data: [...state.people.values()].map(withProfile), page: 1, limit: 25 }];
    const found = state.people.get(id);
    if (!found) return [{ message: 'Subscriber not found' }, 404];
    if (part === 'inbox-token') {
      const token = `fixture-token-${++state.issued}`;
      state.tokens.add(token);
      return [
        {
          subscriberId: id,
          applicationIdentifier: 'fixture-environment',
          backendUrl: fixtureUrl,
          token,
          expiresAt: new Date(Date.now() + 86400000 + state.issued).toISOString(),
        },
      ];
    }
    if (part === 'preferences') {
      if (method === 'PUT') Object.assign(state.preferences.global, body.channels);
      return [{ global: state.preferences.global, workflows: [] }];
    }
    return [withProfile(found)];
  }
  if (section === 'topics') {
    if (!id) {
      if (method === 'POST') {
        state.topics.set(String(body.key), {
          id: randomUUID(),
          key: String(body.key),
          name: body.name,
          created_at: at(0),
          members: new Map(),
        });
        return [{ key: body.key, name: body.name }, 201];
      }
    }
    return [{ message: 'Not found' }, 404];
  }
  if (section === 'integrations') {
    if (id === 'catalog') return [catalog];
    if (!id && method === 'POST') {
      const { credentials = {}, primary, ...row } = body;
      const made = {
        id: randomUUID(),
        active: true,
        priority: 0,
        conditions: null,
        created_at: at(0),
        ...row,
        is_primary: Boolean(primary),
      };
      state.integrations.set(made.id, { ...made, credentials });
      return [made, 201];
    }
    if (!id)
      return [
        {
          data: [...state.integrations.values()].map(({ credentials, ...row }) => ({
            ...row,
            credentials: Object.keys(credentials as Row),
          })),
        },
      ];
    const row = state.integrations.get(id);
    if (!row) return [{ message: 'Integration not found' }, 404];
    if (method === 'DELETE') state.integrations.delete(id);
    return [{ id }];
  }
  return undefined;
}

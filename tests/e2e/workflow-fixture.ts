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
  people: new Map<string, Row>(),
  topics: new Map<string, Row & { members: Set<string> }>(),
  integrations: new Map<string, Row>(),
});
let state = blank();
const person = (id: string, profile: Row = {}) => ({
  id: randomUUID(),
  subscriber_id: id,
  profile: { subscriberId: id, data: {}, ...profile },
  preferences: {},
  created_at: at(60),
  updated_at: at(60),
});

export function resetWorkflowFixture() {
  for (const stream of state.streams) stream.end();
  state.held?.();
  state = blank();
  state.people.set(reader, person(reader, { firstName: 'Fixture', email: 'reader@example.test' }));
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
type Trigger = Row & { id: string; workflow_id: string; transaction_id: string; status: string };

function runsOf(trigger: Trigger) {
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
    payload: trigger.payload ?? {},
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
    chat: [{ id: 'slack', name: 'Slack', credentials: [] }],
    email: [{ id: 'smtp', name: 'Flare SMTP relay' }],
    in_app: [{ id: 'flare', name: 'Flare Inbox', credentials: [] }],
    push: [
      {
        id: 'apns',
        name: 'Apple Push',
        credentials: ['privateKey', 'keyId', 'teamId', 'bundleId'],
      },
    ],
    sms: [{ id: 'twilio', name: 'Twilio', credentials: ['accountSid', 'token', 'from'] }],
  },
};

export function workflowFixture(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Row,
  triggers: Trigger[],
): Reply | undefined {
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const [section, id, part, run, action] = parts;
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
    const data = runs.filter((row) =>
      (['status', 'subscriber_id', 'transaction_id'] as const).every(
        (name) => !query.get(name) || query.get(name) === row[name],
      ),
    );
    return [{ object: 'list', has_more: false, data }];
  }
  if (section === 'subscribers') {
    if (id === 'batch' && method === 'POST') {
      const data = (body.subscribers as Row[]).map(({ subscriber_id, ...profile }, index) => {
        const key = String(subscriber_id);
        if (!String(profile.email ?? '@').includes('@'))
          return {
            index,
            status: 'failed',
            subscriber_id: key,
            error: { code: 'validation_error', message: 'The email address is not valid.' },
          };
        state.people.set(key, person(key, { email: profile.email, firstName: profile.first_name }));
        return { index, status: 'created', subscriber_id: key };
      });
      return [{ object: 'list', data }];
    }
    if (!id) {
      if (method === 'POST') {
        const key = String(body.subscriberId);
        const { subscriberId: _, ...profile } = body;
        state.people.set(key, person(key, profile));
        return [state.people.get(key), 201];
      }
      const word = (query.get('q') ?? '').toLowerCase();
      const page = Number(query.get('page') ?? 1);
      const limit = Number(query.get('limit') ?? 25);
      const rows = [...state.people.values()].filter((row) =>
        JSON.stringify(row).toLowerCase().includes(word),
      );
      return [{ data: rows.slice((page - 1) * limit, page * limit), page, limit }];
    }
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
    return [found];
  }
  if (section === 'topics') {
    if (!id) {
      if (method === 'POST')
        state.topics.set(String(body.key), {
          id: randomUUID(),
          key: body.key,
          name: body.name,
          created_at: at(0),
          members: new Set(),
        });
      return [
        {
          data: [...state.topics.values()].map(({ members, ...row }) => ({
            ...row,
            subscribers: members.size,
          })),
        },
      ];
    }
    const topic = state.topics.get(id);
    if (!topic) return [{ message: 'Topic not found' }, 404];
    const ids = body.subscribers as string[];
    const before = topic.members.size;
    for (const one of ids)
      if (method === 'DELETE') topic.members.delete(one);
      else topic.members.add(one);
    return [{ added: topic.members.size - before, removed: before - topic.members.size }];
  }
  if (section === 'integrations') {
    if (id === 'catalog') return [catalog];
    if (!id && method === 'POST') {
      const { credentials: _, primary, ...row } = body;
      const made = {
        id: randomUUID(),
        active: true,
        priority: 0,
        conditions: null,
        created_at: at(0),
        ...row,
        is_primary: Boolean(primary),
      };
      state.integrations.set(made.id, made);
      return [made, 201];
    }
    if (!id) return [{ data: [...state.integrations.values()] }];
    const row = state.integrations.get(id);
    if (!row) return [{ message: 'Integration not found' }, 404];
    if (method === 'DELETE') state.integrations.delete(id);
    else
      Object.assign(row, {
        active: body.active,
        is_primary: body.primary,
        priority: body.priority,
      });
    return [row];
  }
  return undefined;
}

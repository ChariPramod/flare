export type InboxAccess = {
  subscriberId: string;
  applicationIdentifier: string;
  backendUrl: string;
  token: string;
  expiresAt: string;
};
export type InboxFilter = 'active' | 'unread' | 'archived' | 'all';
export type InboxAction = 'primary' | 'secondary';
type InboxButton = {
  label: string;
  redirect: { url: string; target?: string } | null;
  completed_at: string | null;
};
export type InboxNotification = {
  id: string;
  workflow_id: string;
  subject: string | null;
  body: string;
  avatar: string | null;
  redirect: { url: string; target?: string } | null;
  primary_action: InboxButton | null;
  secondary_action: InboxButton | null;
  tags: string[];
  severity: string;
  read: boolean;
  archived: boolean;
  created_at: string;
};
export type InboxPage = { data: InboxNotification[]; has_more: boolean };
export type InboxPreferences = {
  global: Record<string, boolean>;
  workflows: { workflow_id: string; name: string; channels: Record<string, boolean> }[];
};
export type InboxEvent = { id?: string; type: string; data: string };

export class InboxError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export const isExpired = (error: unknown) => error instanceof InboxError && error.status === 401;

const pageSize = 20;
const longestWait = 30_000;
const silence = 45_000;
const base = (access: InboxAccess) => `${access.backendUrl.replace(/\/+$/, '')}/inbox`;

async function request(access: InboxAccess, path: string, init: RequestInit = {}) {
  const response = await fetch(`${base(access)}/${path}`, {
    ...init,
    cache: 'no-store',
    credentials: 'omit',
    headers: { Authorization: `Bearer ${access.token}`, ...init.headers },
  }).catch((error: unknown) => {
    if (init.signal?.aborted) throw error;
    throw new InboxError(`The Flare API at ${access.backendUrl} did not answer.`, 0);
  });
  if (response.ok) return response;
  const problem = (await response.json().catch(() => ({}))) as { message?: string };
  throw new InboxError(problem.message ?? 'The inbox did not answer.', response.status);
}

async function send<T>(access: InboxAccess, path: string, method: string, body?: unknown) {
  const response = await request(access, path, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  return (await response.json()) as T;
}

export const inbox = {
  async list(access: InboxAccess, status: InboxFilter, after?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ status, limit: String(pageSize) });
    if (after) query.set('after', after);
    const response = await request(access, `notifications?${query}`, { signal });
    return (await response.json()) as InboxPage;
  },
  async unread(access: InboxAccess, signal?: AbortSignal) {
    const response = await request(access, 'unread-count', { signal });
    return ((await response.json()) as { unread: number }).unread;
  },
  async preferences(access: InboxAccess, signal?: AbortSignal) {
    const response = await request(access, 'preferences', { signal });
    return (await response.json()) as InboxPreferences;
  },
  mark: (access: InboxAccess, id: string, marks: { read?: boolean; archived?: boolean }) =>
    send<InboxNotification>(access, `notifications/${id}`, 'PATCH', marks),
  readAll: (access: InboxAccess) => send(access, 'notifications/read', 'POST'),
  act: (access: InboxAccess, id: string, action: InboxAction) =>
    send<InboxNotification>(access, `notifications/${id}/actions/${action}`, 'POST'),
  choose: (
    access: InboxAccess,
    choice: { workflow_id?: string; channels: Record<string, boolean> },
  ) => send<InboxPreferences>(access, 'preferences', 'PATCH', choice),
};

export function readEvents(text: string): { events: InboxEvent[]; rest: string } {
  const blocks = text.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? '';
  const events = blocks.flatMap((block) => {
    const event: InboxEvent = { type: 'message', data: '' };
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      const [, name, value] = line.match(/^([a-z]+): ?(.*)$/) ?? [];
      if (name === 'event') event.type = value!;
      if (name === 'id') event.id = value;
      if (name === 'data') data.push(value!);
    }
    return data.length ? [{ ...event, data: data.join('\n') }] : [];
  });
  return { events, rest };
}

const pause = (length: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, length);
    signal.addEventListener('abort', done);
  });

async function receive(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: InboxEvent) => void,
  alive: () => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    alive();
    const { events, rest } = readEvents(text + decoder.decode(value, { stream: true }));
    text = rest;
    events.forEach(onEvent);
  }
}

export async function listen(
  access: InboxAccess,
  {
    signal,
    onEvent,
    onLive,
    onExpired,
  }: {
    signal: AbortSignal;
    onEvent: (event: InboxEvent) => void;
    onLive: (live: boolean) => void;
    onExpired: () => void;
  },
) {
  let last: string | undefined;
  let failures = 0;
  while (!signal.aborted) {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    signal.addEventListener('abort', stop);
    let timer = setTimeout(stop, silence);
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(stop, silence);
    };
    try {
      const response = await request(access, 'stream', {
        signal: attempt.signal,
        headers: { Accept: 'text/event-stream', ...(last && { 'Last-Event-ID': last }) },
      });
      if (signal.aborted) return;
      failures = 0;
      onLive(true);
      await receive(
        response.body!,
        (event) => {
          last = event.id ?? last;
          onEvent(event);
        },
        alive,
      );
    } catch (error) {
      if (signal.aborted) return;
      if (isExpired(error)) {
        onExpired();
        return;
      }
      failures++;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      attempt.abort();
    }
    if (signal.aborted) return;
    onLive(false);
    await pause(Math.min(2000 * 2 ** failures, longestWait), signal);
  }
}

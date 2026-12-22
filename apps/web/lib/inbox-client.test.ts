import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inbox, listen, readEvents, type InboxAccess, type InboxEvent } from './inbox-client';

const access: InboxAccess = {
  subscriberId: 'ada',
  applicationIdentifier: 'environment',
  backendUrl: 'https://api.example.test/',
  token: 'inbox-token',
  expiresAt: '2026-12-23T00:00:00Z',
};
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('sends the token in a header and never in the address or with cookies', async () => {
  fetcher.mockResolvedValue(Response.json({ data: [], has_more: false }));
  await inbox.list(access, 'unread', 'last');
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(
    'https://api.example.test/inbox/notifications?status=unread&limit=20&after=last',
  );
  expect(init).toMatchObject({
    credentials: 'omit',
    headers: { Authorization: 'Bearer inbox-token' },
  });
});
it('keeps the message and the status of a refusal', async () => {
  fetcher.mockResolvedValue(Response.json({ message: 'Expired' }, { status: 401 }));
  await expect(inbox.unread(access)).rejects.toMatchObject({ message: 'Expired', status: 401 });
  fetcher.mockRejectedValue(new TypeError('private detail'));
  await expect(inbox.unread(access)).rejects.toMatchObject({
    message: 'The Flare API at https://api.example.test/ did not answer.',
  });
});
it('reads events that arrive in pieces and skips comments', () => {
  const first = readEvents('retry: 2000\n: connected\n\nid: 1\nevent: notification\ndata: {"a"');
  expect(first.events).toEqual([]);
  const second = readEvents(`${first.rest}:1}\n\n: heartbeat\n\nevent: unread_count\n`);
  expect(second.events).toEqual([{ id: '1', type: 'notification', data: '{"a":1}' }]);
  expect(second.rest).toBe('event: unread_count\n');
});
it('resumes a dropped stream after the last event and stops on an expired token', async () => {
  vi.useFakeTimers();
  const events: InboxEvent[] = [];
  const live: boolean[] = [];
  const expired = vi.fn();
  fetcher
    .mockResolvedValueOnce(new Response('id: 7\nevent: notification\ndata: {}\n\n'))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({ message: 'Expired' }, { status: 401 }));
  const listening = listen(access, {
    signal: new AbortController().signal,
    onEvent: (event) => events.push(event),
    onLive: (value) => live.push(value),
    onExpired: expired,
  });
  await vi.advanceTimersByTimeAsync(10_000);
  await listening;
  expect(events).toHaveLength(1);
  expect(live).toEqual([true, false, false]);
  expect(expired).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    Array(3).fill('https://api.example.test/inbox/stream'),
  );
  expect(fetcher.mock.calls[1]![1]!.headers).toMatchObject({ 'Last-Event-ID': '7' });
});
it('stops when the page leaves', async () => {
  vi.useFakeTimers();
  const leaving = new AbortController();
  fetcher.mockImplementation(async () => new Response(''));
  const listening = listen(access, {
    signal: leaving.signal,
    onEvent: vi.fn(),
    onLive: vi.fn(),
    onExpired: vi.fn(),
  });
  await vi.advanceTimersByTimeAsync(100);
  leaving.abort();
  await listening;
  expect(fetcher).toHaveBeenCalledOnce();
});

'use client';
import { useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { api, isMissing } from '../../lib/api';
import { useArrivals } from '../sending-list';
import { inboxPath, type Listed, type Thread } from './data';
import { threadsQuery, type View } from './view';

const pageSize = 50;
const refresh = 5000;
const threadId = ({ id }: Thread) => id;

export function useThreads(inbox: string, view: View, active: boolean) {
  const place = `${inbox}/${threadsQuery(view, pageSize)}`;
  const [older, setOlder] = useState<{ place: string; after: string[] }>({ place, after: [] });
  const [hidden, setHidden] = useState<{ place: string; ids: string[] }>({ place, ids: [] });
  const after = older.place === place ? older.after : [];
  const pages = useQueries({
    queries: [undefined, ...after].map((cursor) => {
      const path = `${inboxPath(inbox)}/${threadsQuery(view, pageSize, cursor)}`;
      return {
        queryKey: ['api', path],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          api<Listed<Thread>>(path, 'GET', undefined, undefined, signal),
        refetchInterval: cursor ? (false as const) : refresh,
        enabled: active,
        retry: false,
      };
    }),
  });
  const first = pages[0]!;
  const [shown, setShown] = useState<{ place: string; rows: Thread[] | undefined }>({
    place,
    rows: first.data?.data,
  });
  if (first.data && (shown.rows !== first.data.data || shown.place !== place))
    setShown({ place, rows: first.data.data });
  const arrived = useArrivals(shown.rows, threadId, shown.place);
  const seen = new Set<string>();
  const loaded =
    shown.place === place
      ? [shown.rows ?? [], ...pages.slice(1).map((page) => page.data?.data ?? [])].flat()
      : (shown.rows ?? []);
  const gone = hidden.place === shown.place ? hidden.ids : [];
  const rows = loaded.filter(({ id }) => {
    const fresh = !seen.has(id) && !gone.includes(id);
    seen.add(id);
    return fresh;
  });
  if (gone.some((id) => !seen.has(id)))
    setHidden({ place: shown.place, ids: gone.filter((id) => seen.has(id)) });
  const last = pages.at(-1)!;
  if (after.length && isMissing(last.error)) setOlder({ place, after: after.slice(0, -1) });
  const tail = last.data?.data.at(-1)?.id;
  return {
    rows: shown.rows ? rows : undefined,
    place: shown.place,
    stale: shown.place !== place,
    arrived,
    error: first.error,
    fetching: first.isFetching,
    retry: () => void first.refetch(),
    more:
      last.data?.has_more && tail ? () => setOlder({ place, after: [...after, tail] }) : undefined,
    loadingMore: after.length > 0 && last.isPending,
    hide: (id: string) => setHidden({ place: shown.place, ids: [...gone, id] }),
    show: (id: string) =>
      setHidden((now) => ({ ...now, ids: now.ids.filter((other) => other !== id) })),
  };
}

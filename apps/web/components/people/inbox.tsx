'use client';

import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { Archive, ArchiveRestore, Check, Mail, MailOpen, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { date } from '../../lib/api';
import {
  inbox,
  isExpired,
  listen,
  type InboxAccess,
  type InboxAction,
  type InboxFilter,
  type InboxNotification,
  type InboxPage,
} from '../../lib/inbox-client';
import { Avatar } from '../ds/avatar';
import { Button, IconButton } from '../ds/button';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import live from '../ds/live-rows.module.css';
import { AnimatedNumber } from '../ds/motion';
import { Segment, Segmented } from '../ds/segmented';
import { SkeletonRow, SkeletonSwap } from '../ds/skeleton';
import { StatusDot } from '../ds/status-dot';
import { Tooltip } from '../ds/tooltip';
import { useArrivals } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { ago } from '../side-panel/sections/numbers';
import styles from './inbox.module.css';
import { allChannels, PreferenceGrid } from './preference-grid';

const pollEvery = 10_000;
const filters: [InboxFilter, string][] = [
  ['active', 'Inbox'],
  ['unread', 'Unread'],
  ['archived', 'Archived'],
  ['all', 'All'],
];
const nothing: Record<InboxFilter, [title: string, text: string]> = {
  active: ['Nothing here yet', 'A workflow with an in-app step puts its messages here, live.'],
  unread: ['Everything is read', 'New messages show up here the moment they arrive.'],
  archived: ['Nothing is archived', 'Archived messages stay here and can be moved back.'],
  all: ['Nothing here yet', 'A workflow with an in-app step puts its messages here, live.'],
};
const fits = (item: InboxNotification, filter: InboxFilter) =>
  filter === 'all' ||
  (filter === 'archived' ? item.archived : !item.archived && (filter === 'active' || !item.read));

type Pages = InfiniteData<InboxPage, string | undefined>;

function put(pages: Pages | undefined, item: InboxNotification, filter: InboxFilter) {
  if (!pages) return pages;
  const known = pages.pages.some(({ data }) => data.some(({ id }) => id === item.id));
  const newest = pages.pages[0]?.data[0];
  const arrives = !known && fits(item, filter) && (!newest || item.created_at > newest.created_at);
  return {
    ...pages,
    pages: pages.pages.map((page, index) => ({
      ...page,
      data: [
        ...(arrives && index === 0 ? [item] : []),
        ...page.data
          .map((old) => (old.id === item.id ? item : old))
          .filter((old) => old.id !== item.id || fits(old, filter)),
      ],
    })),
  };
}

function Address({ item }: { item: InboxNotification }) {
  if (!item.redirect?.url) return null;
  return (
    <span className={styles.address}>
      In your product this opens <code>{item.redirect.url}</code>
    </span>
  );
}

function Row({
  item,
  writable,
  busy,
  arrived,
  onOpen,
  onMark,
  onAct,
}: {
  item: InboxNotification;
  writable: boolean;
  busy: boolean;
  arrived: boolean;
  onOpen: () => void;
  onMark: (marks: { read?: boolean; archived?: boolean }) => void;
  onAct: (action: InboxAction) => void;
}) {
  const title = item.subject || item.body;
  const words = (
    <>
      <span className={styles.subject}>{title}</span>
      {item.subject && <span className={styles.body}>{item.body}</span>}
      <Address item={item} />
    </>
  );
  const actions = (['primary', 'secondary'] as const).flatMap((kind) => {
    const action = item[`${kind}_action`];
    return action ? [{ kind, ...action }] : [];
  });
  return (
    <li
      data-notification={item.id}
      data-unread={!item.read || undefined}
      data-live={arrived ? 'arrived' : undefined}
      className={`${live.row} ${styles.row}`}
    >
      <div className={`${live.clip} ${styles.clip}`}>
        {arrived && <span aria-hidden="true" data-reduced="fade" className={live.tint} />}
        <span className={styles.mark}>
          {!item.read && (
            <>
              <StatusDot tone="blue" />
              <span className="visually-hidden">Unread</span>
            </>
          )}
        </span>
        {item.avatar?.startsWith('https://') && (
          <Avatar name={title} src={item.avatar} decorative className={styles.avatar} />
        )}
        <div className={styles.words}>
          {writable ? (
            <button type="button" data-open="" className={styles.open} onClick={onOpen}>
              {words}
            </button>
          ) : (
            <div className={styles.open}>{words}</div>
          )}
          {actions.length > 0 && (
            <div className={styles.actions}>
              {actions.map(({ kind, label, completed_at }) =>
                completed_at || !writable ? (
                  <span key={kind} className={styles.chosen}>
                    {completed_at && <Check size={14} aria-hidden="true" />}
                    {label}
                    {completed_at && <span className="visually-hidden">, chosen</span>}
                  </span>
                ) : (
                  <Button
                    key={kind}
                    size="sm"
                    variant={kind === 'primary' ? 'primary' : 'outline'}
                    disabled={busy}
                    onClick={() => onAct(kind)}
                  >
                    {label}
                  </Button>
                ),
              )}
            </div>
          )}
        </div>
        <div className={styles.end}>
          <Tooltip label={date(item.created_at)}>
            <time dateTime={item.created_at} className={styles.time}>
              {ago(item.created_at)}
            </time>
          </Tooltip>
          {writable && (
            <span className={styles.tools}>
              <IconButton
                size="xs"
                label={item.read ? `Mark “${title}” as unread` : `Mark “${title}” as read`}
                onClick={() => onMark({ read: !item.read })}
              >
                {item.read ? (
                  <Mail size={16} aria-hidden="true" />
                ) : (
                  <MailOpen size={16} aria-hidden="true" />
                )}
              </IconButton>
              <IconButton
                size="xs"
                label={item.archived ? `Move “${title}” back` : `Archive “${title}”`}
                onClick={() => onMark({ archived: !item.archived })}
              >
                {item.archived ? (
                  <ArchiveRestore size={16} aria-hidden="true" />
                ) : (
                  <Archive size={16} aria-hidden="true" />
                )}
              </IconButton>
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

function Choices({ access, writable }: { access: InboxAccess; writable: boolean }) {
  const client = useQueryClient();
  const key = ['inbox', access.subscriberId, access.expiresAt, 'preferences'];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => inbox.preferences(access, signal),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const saved = query.data;
  const used = allChannels.filter((channel) =>
    saved?.workflows.some(({ channels }) => channel in channels),
  );
  const every = 'every';
  const rows = saved
    ? [
        {
          id: every,
          name: 'Every workflow',
          channels: Object.fromEntries(
            used.map((channel) => [channel, saved.global[channel] ?? true]),
          ),
        },
        ...saved.workflows
          .filter(({ channels }) => Object.keys(channels).length)
          .map(({ workflow_id, name, channels }) => ({ id: workflow_id, name, channels })),
      ]
    : [];
  return (
    <div className={styles.choices}>
      <p className={styles.note}>
        What this person wants to receive. A choice for one workflow wins over the choice for every
        workflow.
      </p>
      <ProblemBanner
        title={query.error ? 'The preferences did not load' : 'The choice was not saved'}
        error={query.error ?? problem}
        busy={query.isFetching}
        onRetry={query.error ? () => void query.refetch() : undefined}
      />
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the preferences"
        skeleton={
          <>
            <SkeletonRow columns={3} />
            <SkeletonRow columns={3} />
          </>
        }
      >
        {saved &&
          (used.length ? (
            <PreferenceGrid
              label="Inbox preferences"
              rows={rows}
              channels={used}
              writable={writable}
              busy={busy}
              onChange={(row, channel, enabled) => {
                setBusy(true);
                setProblem(undefined);
                inbox
                  .choose(access, {
                    ...(row.id !== every && { workflow_id: row.id }),
                    channels: { [channel]: enabled },
                  })
                  .then(async () => {
                    await query.refetch();
                    await client.invalidateQueries({
                      queryKey: [
                        'api',
                        `subscribers/${encodeURIComponent(access.subscriberId)}/preferences`,
                      ],
                    });
                  }, setProblem)
                  .finally(() => setBusy(false));
              }}
            />
          ) : (
            <EmptyState size="compact" title="Nothing to choose yet">
              Preferences show up as soon as a workflow is active.
            </EmptyState>
          ))}
      </SkeletonSwap>
    </div>
  );
}

export function Inbox({
  access,
  writable,
  onExpired,
}: {
  access: InboxAccess;
  writable: boolean;
  onExpired: () => void;
}) {
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<InboxFilter>('active');
  const [choosing, setChoosing] = useState(false);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState<unknown>();
  const [news, setNews] = useState('');
  const scope = JSON.stringify(['inbox', access.subscriberId, access.expiresAt]);
  const key = JSON.parse(scope) as string[];
  const refetchInterval = connected ? (false as const) : pollEvery;
  const list = useInfiniteQuery({
    queryKey: [...key, 'list', filter],
    queryFn: ({ pageParam, signal }) => inbox.list(access, filter, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.has_more ? page.data.at(-1)?.id : undefined),
    refetchInterval,
    retry: false,
  });
  const unread = useQuery({
    queryKey: [...key, 'unread'],
    queryFn: ({ signal }) => inbox.unread(access, signal),
    refetchInterval,
    retry: false,
  });
  const items = useMemo(() => list.data?.pages.flatMap(({ data }) => data), [list.data]);
  const arrived = useArrivals(items, ({ id }) => id, `${filter}/${list.data?.pages.length}`);
  const expired = isExpired(list.error) || isExpired(unread.error);

  const apply = (item: InboxNotification) => {
    for (const [value] of filters)
      client.setQueryData<Pages>([...key, 'list', value], (pages) => put(pages, item, value));
  };
  const handlers = useRef({ apply, onExpired });
  useEffect(() => {
    handlers.current = { apply, onExpired };
  });

  useEffect(() => {
    if (expired) handlers.current.onExpired();
  }, [expired]);

  useEffect(() => {
    const place = JSON.parse(scope) as string[];
    const leaving = new AbortController();
    let dropped = false;
    void listen(access, {
      signal: leaving.signal,
      onLive: (now) => {
        setConnected(now);
        if (now && dropped) void client.invalidateQueries({ queryKey: place });
        if (!now) dropped = true;
      },
      onExpired: () => handlers.current.onExpired(),
      onEvent: ({ type, data }) => {
        if (type === 'unread_count') {
          client.setQueryData(
            [...place, 'unread'],
            (JSON.parse(data) as { unread: number }).unread,
          );
          return;
        }
        if (type !== 'notification') return;
        const item = JSON.parse(data) as InboxNotification;
        if (!item.read && !item.archived) setNews(`New message: ${item.subject || item.body}`);
        handlers.current.apply(item);
      },
    });
    return () => leaving.abort();
  }, [access, client, scope]);

  const queue = useRef(Promise.resolve());
  const work = (id: string, change: () => Promise<unknown>) =>
    (queue.current = queue.current.then(() => run(id, change)));
  const run = async (id: string, change: () => Promise<unknown>) => {
    setBusy(id);
    setProblem(undefined);
    try {
      const answer = await change();
      if (id === 'all') await list.refetch();
      else apply(answer as InboxNotification);
      void unread.refetch();
    } catch (error) {
      if (isExpired(error)) onExpired();
      else setProblem(error);
    } finally {
      setBusy('');
    }
  };
  const rowButtons = () => [
    ...(root.current?.querySelectorAll<HTMLElement>('button[data-open]') ?? []),
  ];
  const mark = async (item: InboxNotification, marks: { read?: boolean; archived?: boolean }) => {
    const index = items!.findIndex(({ id }) => id === item.id);
    const leaves = !fits({ ...item, ...marks }, filter);
    await work(item.id, () => inbox.mark(access, item.id, marks));
    if (leaves)
      requestAnimationFrame(() => {
        const rows = rowButtons();
        const next = rows[Math.min(index, rows.length - 1)];
        (next ?? root.current)?.focus();
      });
  };
  const move = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !(event.target as HTMLElement).closest('button[data-open]')) return;
    event.preventDefault();
    const rows = rowButtons();
    const at = rows.indexOf((event.target as HTMLElement).closest('button')!);
    rows[Math.min(Math.max(at + step, 0), rows.length - 1)]?.focus();
  };

  const count = unread.data ?? 0;
  const [title, text] = nothing[filter];
  return (
    <div ref={root} tabIndex={-1} role="group" aria-label="Inbox" className={styles.inbox}>
      <div className={styles.head}>
        <p className={styles.count}>
          <strong>
            <AnimatedNumber value={count} />
          </strong>{' '}
          unread
        </p>
        <span className={styles.state}>
          <StatusDot tone={connected ? 'sage' : 'faint'} />
          {connected ? 'Live' : `Checks every ${pollEvery / 1000} seconds`}
        </span>
        <span className={styles.buttons}>
          {writable && !choosing && count > 0 && (
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'all'}
              onClick={() => void work('all', () => inbox.readAll(access))}
            >
              Mark all as read
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            aria-pressed={choosing}
            leading={<Settings2 size={16} aria-hidden="true" />}
            onClick={() => setChoosing(!choosing)}
          >
            {choosing ? 'Back to messages' : 'Preferences'}
          </Button>
        </span>
      </div>
      <span role="status" className="visually-hidden">
        {news}
      </span>
      {choosing ? (
        <Choices access={access} writable={writable} />
      ) : (
        <>
          <Segmented
            label="Messages"
            size="sm"
            value={filter}
            onValueChange={(value) => setFilter(value as InboxFilter)}
          >
            {filters.map(([value, label]) => (
              <Segment key={value} value={value}>
                {label}
              </Segment>
            ))}
          </Segmented>
          {!expired && (
            <ProblemBanner
              title={list.error ? 'The inbox did not load' : 'The message was not changed'}
              error={list.error ?? problem}
              busy={list.isFetching}
              onRetry={list.error ? () => void list.refetch() : undefined}
            />
          )}
          <SkeletonSwap
            loading={list.isPending}
            label="Loading the inbox"
            skeleton={
              <>
                <SkeletonRow columns={2} />
                <SkeletonRow columns={2} />
                <SkeletonRow columns={2} />
              </>
            }
          >
            {items &&
              (items.length ? (
                <ul aria-label="Messages" className={styles.list} onKeyDown={move}>
                  {items.map((item) => (
                    <Row
                      key={item.id}
                      item={item}
                      writable={writable}
                      busy={busy === item.id}
                      arrived={arrived.has(item.id)}
                      onOpen={() => {
                        if (!item.read) void mark(item, { read: true });
                      }}
                      onMark={(marks) => void mark(item, marks)}
                      onAct={(action) =>
                        void work(item.id, () => inbox.act(access, item.id, action))
                      }
                    />
                  ))}
                </ul>
              ) : (
                <EmptyState
                  size="compact"
                  headingLevel={4}
                  picture={<EmptyPicture name="events" />}
                  title={title}
                >
                  {text}
                </EmptyState>
              ))}
          </SkeletonSwap>
          {list.hasNextPage && (
            <Button
              size="sm"
              variant="outline"
              className={styles.more}
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show older messages
            </Button>
          )}
        </>
      )}
    </div>
  );
}

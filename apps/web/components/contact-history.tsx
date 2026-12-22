'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { api, date } from '../lib/api';
import { eventStory, visibleEvents, type ContactEvent } from '../lib/contact-activity';
import { day, RetryBanner } from './audience-parts';
import styles from './contact-detail.module.css';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { EventTimeline, TimelineEvent } from './ds/event-timeline';
import { SectionCard } from './ds/page-layout';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import { TextLink } from './ds/text-link';

const runWords: Record<string, string> = {
  queued: 'Still running, see where it is',
  waiting: 'Still running, see where it is',
  completed: 'Finished, see what it did',
  skipped: 'Skipped, see why',
  failed: 'Failed, see why',
  canceled: 'Cancelled, see where it stopped',
};
type Page = { data: ContactEvent[]; has_more: boolean };

export function ContactHistory({ id }: { id: string }) {
  const path = `platform/contacts/${id}/activity`;
  const query = useInfiniteQuery({
    queryKey: ['api', path, 'pages'],
    queryFn: ({ pageParam, signal }) =>
      api<Page>(
        `${path}?limit=25${pageParam ? `&after=${pageParam}` : ''}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    initialPageParam: '',
    getNextPageParam: ({ data, has_more }) => (has_more ? data.at(-1)?.id : undefined),
    retry: false,
  });
  const events = query.data && visibleEvents(query.data.pages.flatMap(({ data }) => data));
  return (
    <SectionCard title="What happened" data-tour="audience-history">
      {query.isError && (
        <RetryBanner
          error={query.error}
          retry={() => void (events ? query.fetchNextPage() : query.refetch())}
        >
          The history did not load
        </RetryBanner>
      )}
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the history"
        skeleton={
          <>
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
          </>
        }
      >
        {events &&
          (events.length ? (
            <>
              <EventTimeline aria-label="What happened to this contact">
                {events.map((event) => {
                  const { tone, before, subject, after, href, detail, run } = eventStory(event);
                  return (
                    <TimelineEvent
                      key={event.id}
                      tone={tone}
                      name={
                        <>
                          {before}{' '}
                          {subject &&
                            (href ? (
                              <TextLink variant="quiet" href={href}>
                                {subject}
                              </TextLink>
                            ) : (
                              subject
                            ))}{' '}
                          {after}
                        </>
                      }
                      detail={
                        (detail || run || event.broadcast?.name) && (
                          <span className={styles.event}>
                            {event.broadcast?.name && (
                              <span>
                                Campaign{' '}
                                <TextLink
                                  variant="quiet"
                                  href={`/broadcasts/${event.broadcast.id}`}
                                >
                                  {event.broadcast.name}
                                </TextLink>
                              </span>
                            )}
                            {detail}
                            {run && (
                              <TextLink variant="quiet" href={run.href}>
                                {runWords[run.status] ?? 'See this run'}
                              </TextLink>
                            )}
                          </span>
                        )
                      }
                      time={day(event.created_at)}
                      dateTime={event.created_at}
                      exactTime={date(event.created_at)}
                    />
                  );
                })}
              </EventTimeline>
              {query.hasNextPage && (
                <div className={styles.earlier}>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    Show earlier
                  </Button>
                </div>
              )}
            </>
          ) : (
            <EmptyState
              size="compact"
              picture={<EmptyPicture name="events" />}
              title="Nothing happened yet"
            >
              Emails, opens, clicks and changes of lists or topics show up here.
            </EmptyState>
          ))}
      </SkeletonSwap>
    </SectionCard>
  );
}

'use client';

import { useQuery } from '@tanstack/react-query';
import { Code } from 'lucide-react';
import { useCallback, useState } from 'react';
import { api, useApi, type Session } from '../lib/api';
import type { InboxAccess } from '../lib/inbox-client';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { CodeBlock } from './ds/code-block';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTrigger } from './ds/dialog';
import { SectionCard } from './ds/page-layout';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { Inbox } from './people/inbox';
import { inboxSamples } from './people/inbox-samples';
import styles from './people/people.module.css';
import { ProblemBanner } from './sending-parts';

type InboxSession = Session & { principal: Session['principal'] & { sessionId?: string } };

export function SubscriberInbox({ id, writable }: { id: string; writable: boolean }) {
  const session = useApi<InboxSession>('session', 15000);
  const principal = session.data?.principal;
  const scope = principal
    ? `${principal.sessionId ?? session.data!.user.id}/${principal.orgId}/${principal.environmentId}/${principal.role}/${id}`
    : '';
  const changes = writable && principal?.role !== 'viewer';
  return (
    <SectionCard
      role="region"
      aria-label="In-app inbox"
      title="In-app inbox"
      data-tour="subscribers-inbox"
      description={
        changes
          ? 'What this person sees in your product. Reading or archiving here changes it for them too.'
          : 'What this person sees in your product. You can look, but nothing you do here changes it.'
      }
    >
      {session.error ? (
        <ProblemBanner
          title="Inbox access could not be checked"
          error={session.error}
          busy={session.isFetching}
          onRetry={() => void session.refetch()}
        />
      ) : (
        principal && <ScopedInbox key={scope} scope={scope} id={id} writable={changes} />
      )}
    </SectionCard>
  );
}

function ScopedInbox({ scope, id, writable }: { scope: string; id: string; writable: boolean }) {
  const [round, setRound] = useState(0);
  const [expired, setExpired] = useState(false);
  const expire = useCallback(() => setExpired(true), []);
  const query = useQuery({
    queryKey: ['inbox-access', scope, round],
    queryFn: ({ signal }) =>
      api<InboxAccess>(
        `subscribers/${encodeURIComponent(id)}/inbox-token`,
        'GET',
        undefined,
        undefined,
        signal,
      ),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const reconnect = () => {
    setExpired(false);
    setRound((value) => value + 1);
  };
  return (
    <div className={styles.stack}>
      {expired && (
        <Banner
          tone="amber"
          title="Access to this inbox has ended"
          action={
            <Button size="sm" variant="outline" onClick={reconnect}>
              Reconnect
            </Button>
          }
        >
          An inbox token works for 24 hours. Reconnect to get a new one.
        </Banner>
      )}
      {query.error && !query.data && (
        <ProblemBanner
          title="The inbox could not be opened"
          error={query.error}
          busy={query.isFetching}
          onRetry={reconnect}
        />
      )}
      {!expired && !(query.error && !query.data) && (
        <SkeletonSwap
          loading={query.isPending}
          label="Opening the inbox"
          skeleton={
            <>
              <SkeletonRow columns={2} />
              <SkeletonRow columns={2} />
              <SkeletonRow columns={2} />
            </>
          }
        >
          {query.data && (
            <Inbox
              key={query.data.expiresAt}
              access={query.data}
              writable={writable}
              onExpired={expire}
            />
          )}
        </SkeletonSwap>
      )}
      {query.data && <InboxCode access={query.data} />}
    </div>
  );
}

function InboxCode({ access }: { access: InboxAccess }) {
  const samples = inboxSamples({
    api: access.backendUrl,
    environment: access.applicationIdentifier,
    subscriber: access.subscriberId,
  });
  return (
    <Dialog>
      <div className={styles.foot}>
        <span>This inbox runs on public calls, so your product can show the same one.</span>
        <DialogTrigger asChild>
          <Button size="sm" variant="outline" leading={<Code size={16} aria-hidden="true" />}>
            Get the code
          </Button>
        </DialogTrigger>
      </div>
      <DialogContent size="wide">
        <DialogHeader
          title="Put this inbox in your product"
          description="Your server asks for a token with your API key. The browser uses that token to read, change and follow one person’s messages."
        />
        <DialogBody>
          <Tabs defaultValue={samples[0]!.name} variant="pill">
            <TabsList label="Language">
              {samples.map(({ name }) => (
                <Tab key={name} value={name}>
                  {name}
                </Tab>
              ))}
            </TabsList>
            {samples.map(({ name, language, code }) => (
              <TabPanel key={name} value={name}>
                <CodeBlock code={code} language={language} className={styles.code} />
              </TabPanel>
            ))}
          </Tabs>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

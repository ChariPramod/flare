'use client';
import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import { ApiError, date, duration, pretty, useAction, useApi } from '../../lib/api';
import { hrefOf, kindNames } from '../../lib/connections';
import { StatusPill, type Tone } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { EventTimeline, TimelineEvent } from '../ds/event-timeline';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { ReadError } from '../monitoring/parts';
import { PageTrail } from '../page-trail';
import { NotFound } from '../sending-parts';
import styles from './operations.module.css';
import { useWebhooks } from './webhook-parts';
import { explainAttempt, objectOf, webhookName } from './webhook-data';

export type Delivery = {
  id: string;
  endpoint_id: string;
  endpoint_name: string;
  event_id: string;
  type: string;
  status: string;
  attempts: number;
  created_at: string;
};
type Attempt = {
  ordinal: number;
  url: string;
  status_code: number | null;
  error: string | null;
  response_excerpt: string | null;
  latency_ms: number | null;
  started_at: string;
};
export type DeliveryDetail = Omit<Delivery, 'attempts' | 'endpoint_name' | 'type'> & {
  type?: string;
  payload: string;
  error: string | null;
  attempts: Attempt[];
};

const states: Record<string, [Tone, string]> = {
  pending: ['amber', 'Waiting'],
  delivering: ['blue', 'Delivering'],
  delivered: ['sage', 'Delivered'],
  failed: ['red', 'Failed'],
};
export function DeliveryState({ status }: { status: string }) {
  const [tone, text] = states[status] ?? ['neutral', status];
  return <StatusPill tone={tone}>{text}</StatusPill>;
}

export const useDelivery = (id: string) =>
  useApi<DeliveryDetail>(`webhook-deliveries/${encodeURIComponent(id)}`, 5000);

const payloadText = (payload: string) => {
  try {
    return pretty(JSON.parse(payload));
  } catch {
    return payload;
  }
};
export function DeliveryContent({ query }: { query: ReturnType<typeof useDelivery> }) {
  const delivery = query.data;
  const webhooks = useWebhooks().data?.data;
  if (!delivery) return <ReadError query={query} />;
  const webhook = webhooks?.find(({ id }) => id === delivery.endpoint_id);
  const about = objectOf(delivery.payload);
  const latest = delivery.attempts.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  const advice = latest && delivery.status !== 'delivered' && explainAttempt(latest.status_code);
  return (
    <div className={styles.body}>
      <ReadError query={query} />
      {delivery.error && (
        <Banner tone="red" title="The last attempt failed">
          {delivery.error} {advice}
        </Banner>
      )}
      <KeyValueList>
        <KeyValue label="Status">
          <DeliveryState status={delivery.status} />
        </KeyValue>
        <KeyValue label="Sent to">
          <TextLink href={hrefOf('webhook', { id: delivery.endpoint_id })}>
            {webhook ? webhookName(webhook) : 'Open the webhook'}
          </TextLink>
        </KeyValue>
        {about && (
          <KeyValue label="About">
            <TextLink href={hrefOf(about.kind, about.place)}>
              Open the {kindNames[about.kind][0].toLowerCase()}
            </TextLink>
          </KeyValue>
        )}
        <KeyValue label="Event ID" mono copy={delivery.event_id}>
          {delivery.event_id}
        </KeyValue>
        <KeyValue label="Created">{date(delivery.created_at)}</KeyValue>
      </KeyValueList>
      <section className={styles.part}>
        <h3>Attempt history</h3>
        {delivery.attempts.length ? (
          <EventTimeline>
            {delivery.attempts
              .toSorted((a, b) => b.ordinal - a.ordinal)
              .map((attempt) => {
                const arrived =
                  attempt.status_code !== null &&
                  attempt.status_code >= 200 &&
                  attempt.status_code < 300;
                return (
                  <TimelineEvent
                    key={attempt.ordinal}
                    tone={arrived ? 'sage' : 'red'}
                    name={`Attempt ${attempt.ordinal} · ${attempt.status_code ?? 'No response'}`}
                    time={date(attempt.started_at)}
                    dateTime={attempt.started_at}
                    detail={
                      <div className={styles.attempt}>
                        <span>
                          {attempt.latency_ms !== null &&
                            `${attempt.status_code === null ? 'Gave up after' : 'Answered in'} ${duration(attempt.latency_ms)}. `}
                          {attempt.url}
                        </span>
                        {attempt.error && <span data-tone="red">{attempt.error}</span>}
                        {attempt.response_excerpt ? (
                          <CodeBlock language="response" code={attempt.response_excerpt} />
                        ) : (
                          <span>No response body</span>
                        )}
                      </div>
                    }
                  />
                );
              })}
          </EventTimeline>
        ) : (
          <p>Flare has not tried this delivery yet.</p>
        )}
      </section>
      <section className={styles.part}>
        <h3>Signed payload</h3>
        <CodeBlock language="json" code={payloadText(delivery.payload)} />
        <p>
          The event ID and body stay the same on every attempt. Only the signature time changes.
        </p>
      </section>
    </div>
  );
}

export function ReplayButton({ delivery }: { delivery: DeliveryDetail }) {
  const [asking, setAsking] = useState(false);
  const replay = useAction(`webhook-deliveries/${delivery.id}/replay`, 'POST', false, {
    successMessage: 'Webhook replay requested',
  });
  const busy = delivery.status === 'delivering';
  return (
    <>
      <Button
        variant="primary"
        leading={<RotateCw size={16} />}
        disabled={busy}
        onClick={() => setAsking(true)}
      >
        {busy ? 'Delivering now' : 'Replay'}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Replay this event?"
        description="The replay keeps the same event ID, so your receiver may skip an event it already handled."
        confirmLabel="Replay event"
        confirmVariant="primary"
        icon={<RotateCw size={18} />}
        onConfirm={() => replay.mutateAsync({}).then(() => undefined)}
      />
    </>
  );
}

export function DeliveryDrawer({
  id,
  open,
  writable,
  onClose,
}: {
  id: string;
  open: boolean;
  writable: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent>{id && <DeliveryFace id={id} writable={writable} />}</DrawerContent>
    </Drawer>
  );
}

function DeliveryFace({ id, writable }: { id: string; writable: boolean }) {
  const query = useDelivery(id);
  return (
    <>
      <DrawerHeader
        title={query.data?.type ?? 'Event delivery'}
        description="Every attempt, newest first."
      />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
          <DeliveryContent query={query} />
        </SkeletonSwap>
      </DrawerBody>
      {query.data && (
        <DrawerFooter>
          <Button variant="outline" href={`/webhooks/delivery/${id}`}>
            Open its page
          </Button>
          {writable && <ReplayButton delivery={query.data} />}
        </DrawerFooter>
      )}
    </>
  );
}

export function DeliveryPage({ id, writable }: { id: string; writable: boolean }) {
  const query = useDelivery(id);
  const delivery = query.data;
  const missing = query.error instanceof ApiError && query.error.status < 500;
  return (
    <PageBody>
      <PageTrail items={[{ label: 'Event delivery' }]} />
      <PageHeader
        title={delivery?.type ?? 'Event delivery'}
        description="One event sent to one endpoint, with every attempt."
        actions={
          delivery && [{ label: 'Open the webhook', href: `/webhooks/${delivery.endpoint_id}` }]
        }
      />
      {!delivery && missing ? (
        <NotFound
          title="This delivery could not be opened"
          error={query.error}
          back={{ label: 'All webhooks', href: '/webhooks' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <SectionCard
          title="Delivery"
          role="region"
          aria-label="Delivery"
          action={writable && delivery && <ReplayButton delivery={delivery} />}
        >
          <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
            <DeliveryContent query={query} />
          </SkeletonSwap>
        </SectionCard>
      )}
    </PageBody>
  );
}

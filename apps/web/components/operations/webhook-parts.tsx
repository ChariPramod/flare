'use client';
import { KeyRound, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { api, date, duration, pretty, useAction, useApi } from '../../lib/api';
import { StatusPill, type Tone } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { EventTimeline, TimelineEvent } from '../ds/event-timeline';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { SecretOnce } from '../ds/secret-once';
import { Switch } from '../ds/switch';
import { TagInput } from '../ds/tag-input';
import { Field, Input } from '../ds/text-field';
import { ReadError, withCode } from '../monitoring/parts';
import { useSearchParams } from 'next/navigation';
import { readPage, writeAddress } from '../sending-list';
import styles from './operations.module.css';
import { ServerTable } from './server-table';

export type Endpoint = {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  disabled_reason: string | null;
  created_at?: string;
};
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
  payload: string;
  error: string | null;
  attempts: Attempt[];
};

export function EndpointPill({ endpoint }: { endpoint: Endpoint }) {
  if (endpoint.enabled) return <StatusPill tone="sage">Active</StatusPill>;
  return endpoint.disabled_reason ? (
    <StatusPill tone="red">Turned off by Flare</StatusPill>
  ) : (
    <StatusPill>Off</StatusPill>
  );
}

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

const eventName = /^(\*|[a-z_]+\.(\*|[a-z_.]+))$/;
const eventProblem = (event: string) =>
  eventName.test(event) ? null : `${event} is not an event name`;
export function EndpointDialog({
  endpoint,
  onSaved,
  onClose,
}: {
  endpoint?: Endpoint;
  onSaved: (result: { secret?: string }) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(endpoint?.name ?? '');
  const [url, setUrl] = useState(endpoint?.url ?? '');
  const [events, setEvents] = useState(endpoint?.events ?? ['email.*']);
  const [enabled, setEnabled] = useState(endpoint?.enabled ?? true);
  const [tried, setTried] = useState(false);
  const save = useAction<{ secret?: string }>(
    endpoint ? `webhooks/${endpoint.id}` : 'webhooks',
    endpoint ? 'PATCH' : 'POST',
    false,
    { successMessage: endpoint ? 'Webhook saved' : 'Webhook added' },
  );
  const wrong = events.map(eventProblem).find(Boolean);
  const problems = {
    name: name.trim() ? undefined : 'Give the endpoint a name',
    url: URL.canParse(url.trim()) ? undefined : 'Enter a full address that starts with https://',
    events: wrong ?? (events.length ? undefined : 'Add one event at least'),
  };
  const shown: Partial<typeof problems> = tried ? problems : {};
  const submit = () => {
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    save.mutate(
      { name: name.trim(), url: url.trim(), events, enabled },
      {
        onSuccess: (result) => {
          onClose();
          onSaved(result);
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent>
        <DialogHeader
          title={endpoint ? 'Edit webhook' : 'Add a webhook'}
          description="Flare signs every request with a secret that only this endpoint has."
        />
        <DialogBody>
          <form
            id="webhook"
            noValidate
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {save.error && <Banner tone="red">{withCode(save.error.message)}</Banner>}
            <Field label="Endpoint name" error={shown.name}>
              <Input
                maxLength={120}
                placeholder="Order service"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="URL" error={shown.url}>
              <Input
                type="url"
                maxLength={2000}
                placeholder="https://api.yourcompany.com/events"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
            <Field
              label="Events"
              help="Event names, or a whole group such as email.* or domain.*."
              error={shown.events}
            >
              <TagInput
                label="Events"
                values={events}
                onValuesChange={setEvents}
                validate={eventProblem}
                placeholder="email.delivered"
              />
            </Field>
            <Switch
              label="Send events to this endpoint"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="webhook" variant="primary" loading={save.isPending}>
            Save endpoint
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader
          title="Save your signing secret"
          description="Your receiver needs it to check that a request comes from Flare."
        />
        <DialogBody>
          <SecretOnce
            value={secret}
            prefix="whsec_"
            label="Signing secret"
            noun="signing secret"
            defaultShown
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            I’ve saved it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RotateDialog({
  endpoint,
  onSecret,
  onClose,
}: {
  endpoint: Endpoint;
  onSecret: (secret: string) => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title="Rotate the signing secret?"
      description="New deliveries carry both signatures for 24 hours. Update your receiver in that time."
      confirmLabel="Rotate secret"
      icon={<KeyRound size={18} />}
      onConfirm={async () => {
        const { secret } = await api<{ secret: string }>(
          `webhooks/${endpoint.id}/rotate`,
          'POST',
          {},
        );
        onSecret(secret);
      }}
    />
  );
}

const filters = [
  ['', 'All'],
  ['delivered', 'Delivered'],
  ['pending', 'Waiting'],
  ['failed', 'Failed'],
] as const;
const pageSize = 25;

export function Deliveries({
  endpoint,
  title,
  onOpen,
}: {
  endpoint?: Endpoint;
  title: string;
  onOpen: (id: string) => void;
}) {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const status = filters.find(([value]) => value === params.get('status'))?.[0] ?? '';
  const search = new URLSearchParams({
    limit: String(pageSize),
    page: String(page),
    ...(endpoint && { endpoint_id: endpoint.id }),
    ...(status && { status }),
  });
  const query = useApi<{ data: Delivery[] }>(`webhook-deliveries?${search}`, 5000, true);
  const columns: TableColumn<Delivery>[] = [
    {
      id: 'type',
      header: 'Event',
      cell: ({ type, event_id }) => (
        <TableTitle title={type} detail={<span title={event_id}>{event_id}</span>} />
      ),
    },
    {
      id: 'status',
      header: 'Status',
      kind: 'pill',
      cell: (row) => <DeliveryState status={row.status} />,
    },
    ...(endpoint
      ? []
      : [
          {
            id: 'endpoint',
            header: 'Endpoint',
            width: 200,
            cell: ({ endpoint_name }: Delivery) => (
              <span title={endpoint_name}>{endpoint_name}</span>
            ),
          },
        ]),
    {
      id: 'attempts',
      header: 'Attempts',
      kind: 'number',
      width: 96,
      cell: ({ attempts }) => <TableNumber value={attempts} />,
    },
    {
      id: 'created',
      header: 'Created',
      width: 168,
      cell: ({ created_at }) => <time dateTime={created_at}>{date(created_at)}</time>,
    },
  ];
  return (
    <ServerTable<Delivery>
      title={title}
      query={query}
      rows={query.data?.data}
      page={page}
      pageSize={pageSize}
      noun="deliveries"
      lines={2}
      rowId={({ id }) => id}
      rowName={({ type }) => type}
      onRowOpen={({ id }) => onOpen(id)}
      columns={columns}
      filters={
        <FilterChips label="Delivery status">
          {filters.map(([value, label]) => (
            <FilterChip
              key={value}
              selected={status === value}
              onSelectedChange={() => writeAddress('', { status: value, page: '' })}
            >
              {label}
            </FilterChip>
          ))}
        </FilterChips>
      }
      filtered={Boolean(status)}
      onClear={() => writeAddress('', { status: '', page: '' })}
      empty={
        <EmptyState
          size="compact"
          picture={<EmptyPicture name="events" />}
          title="No deliveries yet"
        >
          {endpoint
            ? 'Send a test event to see the first one here.'
            : 'Every event sent to one of your endpoints gets a row here.'}
        </EmptyState>
      }
    />
  );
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
  if (!delivery) return <ReadError query={query} />;
  return (
    <div className={styles.body}>
      <ReadError query={query} />
      {delivery.error && (
        <Banner tone="red" title="The last attempt failed">
          {delivery.error}
        </Banner>
      )}
      <KeyValueList>
        <KeyValue label="Status">
          <DeliveryState status={delivery.status} />
        </KeyValue>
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

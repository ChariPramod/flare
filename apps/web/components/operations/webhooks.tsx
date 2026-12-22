'use client';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { ApiError, date, useAction, useApi } from '../../lib/api';
import { Badge } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { TableTitle } from '../ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TableCard } from '../monitoring/table-card';
import { ReadError } from '../monitoring/parts';
import { PageTrail } from '../page-trail';
import { NotFound, ReadOnly } from '../sending-parts';
import { useAddressItem } from './address';
import styles from './operations.module.css';
import {
  Deliveries,
  DeliveryContent,
  EndpointDialog,
  EndpointPill,
  ReplayButton,
  RotateDialog,
  SecretDialog,
  useDelivery,
  type Endpoint,
} from './webhook-parts';

const readOnly =
  'You can read every webhook and delivery here. Changing them needs the developer, admin or owner role.';

function DeliveryDrawer({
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
      <DrawerHeader title="Event delivery" description="Every attempt, newest first." />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={10} />}>
          <DeliveryContent query={query} />
        </SkeletonSwap>
      </DrawerBody>
      {writable && query.data && (
        <DrawerFooter>
          <ReplayButton delivery={query.data} />
        </DrawerFooter>
      )}
    </>
  );
}

function useEndpoints() {
  const client = useQueryClient();
  const endpoints = useApi<Endpoint[]>('webhooks', 10000);
  const refresh = () =>
    void client.invalidateQueries({
      predicate: ({ queryKey: [, path] }) =>
        typeof path === 'string' && /^(webhook|operation-alerts)/.test(path),
    });
  return { endpoints, refresh };
}

export function WebhookList({ writable }: { writable: boolean }) {
  const { endpoints, refresh } = useEndpoints();
  const alerts = useApi<{ id: string; message: string }[]>('operation-alerts', 10000);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState('');
  const delivery = useAddressItem('delivery');
  return (
    <PageBody>
      <PageHeader
        title="Webhooks"
        description="Send signed events to your own services. Every attempt is kept."
        primary={
          writable
            ? { label: 'Add endpoint', icon: <Plus size={16} />, onSelect: () => setAdding(true) }
            : undefined
        }
      />
      {!writable && <ReadOnly>{readOnly}</ReadOnly>}
      {alerts.data?.map(({ id, message }) => (
        <Banner key={id} tone="amber">
          {message}
        </Banner>
      ))}
      <TableCard<Endpoint>
        title="Endpoints"
        query={endpoints}
        rows={endpoints.data ?? []}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        rowHref={({ id }) => `/webhooks/${id}`}
        noun="endpoints"
        lines={2}
        skeletonRows={3}
        empty={{
          title: 'No endpoints yet',
          text: writable
            ? 'Flare posts each delivery, bounce, open and click to the address you give, signed so you can check it.'
            : 'A developer, admin or owner can add one.',
          action: writable && (
            <Button size="sm" onClick={() => setAdding(true)}>
              Add your first endpoint
            </Button>
          ),
        }}
        columns={[
          {
            id: 'name',
            header: 'Endpoint',
            cell: ({ name, url }) => (
              <TableTitle
                title={<span title={name}>{name}</span>}
                detail={<span title={url}>{url}</span>}
              />
            ),
          },
          {
            id: 'status',
            header: 'Status',
            kind: 'pill',
            width: 176,
            cell: (endpoint) => <EndpointPill endpoint={endpoint} />,
          },
          {
            id: 'events',
            header: 'Events',
            width: 264,
            cell: ({ events }) => (
              <span className={styles.oneLine} title={events.join(', ')}>
                {events.slice(0, 2).map((event) => (
                  <Badge key={event}>{event}</Badge>
                ))}
                {events.length > 2 && <Badge>+{events.length - 2}</Badge>}
              </span>
            ),
          },
        ]}
      />
      <Deliveries title="Recent deliveries" onOpen={delivery.show} />
      <DeliveryDrawer {...delivery} writable={writable} onClose={delivery.close} />
      {adding && (
        <EndpointDialog
          onClose={() => setAdding(false)}
          onSaved={(result) => {
            if (result.secret) setSecret(result.secret);
            refresh();
          }}
        />
      )}
      {secret && <SecretDialog secret={secret} onClose={() => setSecret('')} />}
    </PageBody>
  );
}

export function WebhookPage({ id, writable }: { id: string; writable: boolean }) {
  const { endpoints, refresh } = useEndpoints();
  const endpoint = endpoints.data?.find((item) => item.id === id);
  const [open, setOpen] = useState<'edit' | 'rotate'>();
  const [secret, setSecret] = useState('');
  const delivery = useAddressItem('delivery');
  const test = useAction(`webhooks/${id}/test`, 'POST', false, {
    successMessage: 'Test event sent',
  });
  const close = () => setOpen(undefined);
  if (!endpoint && !endpoints.isPending)
    return (
      <PageBody>
        <PageTrail items={[{ label: 'Not found' }]} />
        <PageHeader title="Webhook" />
        <NotFound
          title="This webhook could not be opened"
          error={endpoints.error ?? new Error('It may have been removed, or the link is wrong.')}
          back={{ label: 'All webhooks', href: '/webhooks' }}
          busy={endpoints.isFetching}
          onRetry={() => void endpoints.refetch()}
        />
      </PageBody>
    );
  return (
    <PageBody>
      <PageTrail items={[{ label: endpoint?.name ?? 'Webhook' }]} />
      <PageHeader
        title={endpoint?.name ?? 'Webhook'}
        status={endpoint && <EndpointPill endpoint={endpoint} />}
        description="What Flare sends to this endpoint, and what it answered."
        primary={
          writable && endpoint?.enabled
            ? {
                label: 'Send test',
                icon: <Send size={16} />,
                loading: test.isPending,
                onSelect: () => test.mutate({}, { onSuccess: refresh }),
              }
            : undefined
        }
        actions={
          writable && endpoint
            ? [
                { label: 'Edit', icon: <Pencil size={16} />, onSelect: () => setOpen('edit') },
                {
                  label: 'Rotate secret',
                  icon: <KeyRound size={16} />,
                  onSelect: () => setOpen('rotate'),
                },
              ]
            : undefined
        }
      />
      {!writable && <ReadOnly>{readOnly}</ReadOnly>}
      <ReadError query={endpoints} />
      {test.error && (
        <Banner tone="red" title="The test was not sent">
          {test.error.message}
        </Banner>
      )}
      {endpoint?.disabled_reason && !endpoint.enabled && (
        <Banner
          tone="amber"
          title="Flare turned this endpoint off"
          action={
            writable && (
              <Button size="sm" onClick={() => setOpen('edit')}>
                Turn it on again
              </Button>
            )
          }
        >
          {endpoint.disabled_reason}
        </Banner>
      )}
      <SectionCard title="Endpoint" role="region" aria-label="Endpoint">
        <SkeletonSwap loading={!endpoint} skeleton={<SkeletonText lines={4} />}>
          {endpoint && (
            <KeyValueList>
              <KeyValue label="URL" mono copy={endpoint.url}>
                <span className={styles.wide}>{endpoint.url}</span>
              </KeyValue>
              <KeyValue label="Events">
                <span className={styles.events}>
                  {endpoint.events.map((event) => (
                    <Badge key={event}>{event}</Badge>
                  ))}
                </span>
              </KeyValue>
              {endpoint.created_at && (
                <KeyValue label="Added">{date(endpoint.created_at)}</KeyValue>
              )}
            </KeyValueList>
          )}
        </SkeletonSwap>
      </SectionCard>
      {endpoint && <Deliveries endpoint={endpoint} title="Deliveries" onOpen={delivery.show} />}
      <DeliveryDrawer {...delivery} writable={writable} onClose={delivery.close} />
      {endpoint && open === 'edit' && (
        <EndpointDialog endpoint={endpoint} onClose={close} onSaved={refresh} />
      )}
      {endpoint && open === 'rotate' && (
        <RotateDialog endpoint={endpoint} onClose={close} onSecret={setSecret} />
      )}
      {secret && <SecretDialog secret={secret} onClose={() => setSecret('')} />}
    </PageBody>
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
        title="Event delivery"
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

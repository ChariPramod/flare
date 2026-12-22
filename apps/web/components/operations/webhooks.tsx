'use client';
import { KeyRound, Pencil, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { ApiError, date, useApi } from '../../lib/api';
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
import { webhookName, type Webhook } from './webhook-data';
import { ResumeDialog, TestDialog } from './webhook-dialogs';
import { EndpointDialog } from './webhook-form';
import {
  Deliveries,
  DeliveryContent,
  EndpointPill,
  ReplayButton,
  RotateDialog,
  SecretDialog,
  useDelivery,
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

const useWebhooks = () => useApi<{ data: Webhook[] }>('platform/webhooks?limit=100', 10000);

function PausedBanner({
  webhook,
  named = false,
  writable,
  onResume,
}: {
  webhook: Webhook;
  named?: boolean;
  writable: boolean;
  onResume: () => void;
}) {
  return (
    <Banner
      tone="amber"
      title={named ? `“${webhookName(webhook)}” gets no events` : 'This endpoint gets no events'}
      action={
        writable && (
          <Button size="sm" onClick={onResume}>
            Resume
          </Button>
        )
      }
    >
      {webhook.disabled_reason}
    </Banner>
  );
}

type OperationAlert = { id: string; kind: string; message: string };

export function WebhookList({ writable }: { writable: boolean }) {
  const webhooks = useWebhooks();
  const alerts = useApi<OperationAlert[]>('operation-alerts', 10000);
  const [adding, setAdding] = useState(false);
  const [resuming, setResuming] = useState<Webhook>();
  const [secret, setSecret] = useState('');
  const delivery = useAddressItem('delivery');
  const paused = webhooks.data?.data.filter(
    ({ status, disabled_reason }) => status === 'disabled' && disabled_reason,
  );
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
      {paused?.map((webhook) => (
        <PausedBanner
          key={webhook.id}
          named
          webhook={webhook}
          writable={writable}
          onResume={() => setResuming(webhook)}
        />
      ))}
      {alerts.data
        ?.filter(({ kind }) => kind !== 'webhook.disabled')
        .map(({ id, message }) => (
          <Banner key={id} tone="amber">
            {message}
          </Banner>
        ))}
      <TableCard<Webhook>
        title="Endpoints"
        query={webhooks}
        rows={webhooks.data?.data ?? []}
        rowId={({ id }) => id}
        rowName={webhookName}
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
            cell: (webhook) => (
              <TableTitle
                title={<span title={webhookName(webhook)}>{webhookName(webhook)}</span>}
                detail={<span title={webhook.endpoint}>{webhook.endpoint}</span>}
              />
            ),
          },
          {
            id: 'status',
            header: 'Status',
            kind: 'pill',
            width: 176,
            cell: (webhook) => <EndpointPill webhook={webhook} />,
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
          onSaved={({ signing_secret }) => signing_secret && setSecret(signing_secret)}
        />
      )}
      {resuming && <ResumeDialog webhook={resuming} onClose={() => setResuming(undefined)} />}
      {secret && <SecretDialog secret={secret} onClose={() => setSecret('')} />}
    </PageBody>
  );
}

export function WebhookPage({ id, writable }: { id: string; writable: boolean }) {
  const webhooks = useWebhooks();
  const webhook = webhooks.data?.data.find((item) => item.id === id);
  const [open, setOpen] = useState<'edit' | 'rotate' | 'test'>();
  const [resuming, setResuming] = useState<Webhook>();
  const [secret, setSecret] = useState('');
  const delivery = useAddressItem('delivery');
  const close = () => setOpen(undefined);
  if (!webhook && !webhooks.isPending)
    return (
      <PageBody>
        <PageTrail items={[{ label: 'Not found' }]} />
        <PageHeader title="Webhook" />
        <NotFound
          title="This webhook could not be opened"
          error={webhooks.error ?? new Error('It may have been removed, or the link is wrong.')}
          back={{ label: 'All webhooks', href: '/webhooks' }}
          busy={webhooks.isFetching}
          onRetry={() => void webhooks.refetch()}
        />
      </PageBody>
    );
  const name = webhook ? webhookName(webhook) : 'Webhook';
  return (
    <PageBody>
      <PageTrail items={[{ label: name }]} />
      <PageHeader
        title={name}
        status={webhook && <EndpointPill webhook={webhook} />}
        description="What Flare sends to this endpoint, and what it answered."
        primary={
          writable && webhook
            ? { label: 'Send test', icon: <Send size={16} />, onSelect: () => setOpen('test') }
            : undefined
        }
        actions={
          writable && webhook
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
      <ReadError query={webhooks} />
      {webhook?.status === 'disabled' && webhook.disabled_reason && (
        <PausedBanner webhook={webhook} writable={writable} onResume={() => setResuming(webhook)} />
      )}
      <SectionCard title="Endpoint" role="region" aria-label="Endpoint">
        <SkeletonSwap loading={!webhook} skeleton={<SkeletonText lines={4} />}>
          {webhook && (
            <KeyValueList>
              <KeyValue label="URL" mono copy={webhook.endpoint}>
                <span className={styles.wide}>{webhook.endpoint}</span>
              </KeyValue>
              <KeyValue label="Events">
                <span className={styles.events}>
                  {webhook.events.map((event) => (
                    <Badge key={event}>{event}</Badge>
                  ))}
                </span>
              </KeyValue>
              {webhook.header_names.length > 0 && (
                <KeyValue label="Request headers">
                  <span className={styles.events}>
                    {webhook.header_names.map((header) => (
                      <Badge key={header}>{header}</Badge>
                    ))}
                  </span>
                </KeyValue>
              )}
              <KeyValue label="Added">{date(webhook.created_at)}</KeyValue>
            </KeyValueList>
          )}
        </SkeletonSwap>
      </SectionCard>
      {webhook && <Deliveries endpoint={webhook} title="Deliveries" onOpen={delivery.show} />}
      <DeliveryDrawer {...delivery} writable={writable} onClose={delivery.close} />
      {webhook && open === 'edit' && (
        <EndpointDialog webhook={webhook} onClose={close} onSaved={() => undefined} />
      )}
      {webhook && open === 'rotate' && (
        <RotateDialog webhook={webhook} onClose={close} onSecret={setSecret} />
      )}
      {webhook && open === 'test' && <TestDialog webhook={webhook} onClose={close} />}
      {resuming && <ResumeDialog webhook={resuming} onClose={() => setResuming(undefined)} />}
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

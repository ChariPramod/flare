'use client';
import { KeyRound, Pencil, Plus, Send, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { date, useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Badge } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { TableTitle } from '../ds/data-table';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { TableCard } from '../monitoring/table-card';
import { ReadError } from '../monitoring/parts';
import { PageTrail } from '../page-trail';
import { writeAddress } from '../sending-list';
import { NotFound, ReadOnly } from '../sending-parts';
import { useAddressItem } from './address';
import { LinkedTo } from './linked-to';
import styles from './operations.module.css';
import { shownEvents, webhookName, type Webhook } from './webhook-data';
import { Deliveries } from './webhook-deliveries';
import { DeliveryDrawer } from './webhook-delivery';
import { ResumeDialog, TestDialog } from './webhook-dialogs';
import { EventCatalogue } from './webhook-events';
import { EndpointDialog } from './webhook-form';
import { ReceiveGuide } from './webhook-guide';
import { FailingBanner, HealthTiles, useHealth } from './webhook-health';
import {
  DeleteDialog,
  EndpointPill,
  RotateDialog,
  SecretDialog,
  useWebhooks,
} from './webhook-parts';

const readOnly =
  'You can read every webhook and delivery here. Changing them needs the developer, admin or owner role.';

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

const views = [
  ['endpoints', 'Endpoints'],
  ['events', 'Events'],
  ['receive', 'Receive them'],
] as const;
type View = (typeof views)[number][0];

function Answered({ id }: { id: string }) {
  const { data } = useHealth(id);
  if (!data) return null;
  if (data.success_rate === null) return <span>Nothing sent</span>;
  return (
    <span title={`${data.attempts} attempts in 24 hours`}>
      {data.success_rate}%{data.failed > 0 && ` · ${data.failed} failed`}
    </span>
  );
}

export function WebhookList({ writable }: { writable: boolean }) {
  const asked = useSearchParams().get('view');
  const view: View = views.find(([name]) => name === asked)?.[0] ?? 'endpoints';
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
        description="Flare tells your server what happens to each email, signed. Every attempt is kept."
        controls={
          <Segmented
            label="Show"
            value={view}
            data-tour="webhooks-view"
            onValueChange={(next) =>
              writeAddress(
                '',
                {
                  view: next === 'endpoints' ? '' : next,
                  ...{ q: '', page: '', status: '', type: '', event: '' },
                },
                'push',
              )
            }
          >
            {views.map(([name, label]) => (
              <Segment key={name} value={name}>
                {label}
              </Segment>
            ))}
          </Segmented>
        }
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
      {view === 'receive' && <ReceiveGuide />}
      {view === 'events' && (
        <EventCatalogue webhooks={webhooks.data?.data ?? []} writable={writable} />
      )}
      {view === 'endpoints' && (
        <>
          <TableCard<Webhook>
            tour="webhooks-list"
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
                id: 'answered',
                header: 'Answered well, 24 h',
                width: 176,
                cell: ({ id }) => <Answered id={id} />,
              },
              {
                id: 'events',
                header: 'Events',
                width: 232,
                cell: ({ events }) => {
                  const { shown, more } = shownEvents(events);
                  return (
                    <span className={styles.oneLine} title={events.join(', ')}>
                      {shown.map((event) => (
                        <Badge key={event}>{event}</Badge>
                      ))}
                      {more > 0 && <Badge>+{more}</Badge>}
                    </span>
                  );
                },
              },
            ]}
          />
          <Deliveries title="Recent deliveries" onOpen={delivery.show} />
        </>
      )}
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

function DomainLinks({ ids }: { ids: string[] }) {
  const domains = useApi<{ id: string; name: string }[]>('domains').data ?? [];
  return (
    <span className={styles.events}>
      {ids.map((id) => (
        <TextLink key={id} href={hrefOf('domain', { id })}>
          {domains.find((domain) => domain.id === id)?.name ?? id.slice(0, 8)}
        </TextLink>
      ))}
    </span>
  );
}

export function WebhookPage({ id, writable }: { id: string; writable: boolean }) {
  const webhooks = useWebhooks();
  const webhook = webhooks.data?.data.find((item) => item.id === id);
  const [open, setOpen] = useState<'edit' | 'rotate' | 'test' | 'delete'>();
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
                {
                  label: 'How to receive events',
                  icon: <WebhookIcon size={16} />,
                  href: '/webhooks?view=receive',
                },
                {
                  label: 'Delete',
                  icon: <Trash2 size={16} />,
                  danger: true,
                  onSelect: () => setOpen('delete'),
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
      {webhook?.status === 'enabled' && <FailingBanner id={webhook.id} />}
      {webhook && <HealthTiles id={webhook.id} />}
      <SectionCard
        title="Endpoint"
        role="region"
        aria-label="Endpoint"
        data-tour="webhooks-endpoint"
      >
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
              {Boolean(webhook.domain_ids?.length) && (
                <KeyValue label="Only from">
                  <DomainLinks ids={webhook.domain_ids!} />
                </KeyValue>
              )}
              {Object.keys(webhook.tags ?? {}).length > 0 && (
                <KeyValue label="Only with tag">
                  <span className={styles.events}>
                    {Object.entries(webhook.tags!).map(([name, value]) => (
                      <Badge key={name}>
                        {name}:{value}
                      </Badge>
                    ))}
                  </span>
                </KeyValue>
              )}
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
      {webhook && (
        <Deliveries
          endpoint={webhook}
          title="Deliveries"
          writable={writable}
          onOpen={delivery.show}
        />
      )}
      <LinkedTo kind="webhook" id={id} skip={['webhook-delivery', 'log']} />
      <DeliveryDrawer {...delivery} writable={writable} onClose={delivery.close} />
      {webhook && open === 'edit' && (
        <EndpointDialog webhook={webhook} onClose={close} onSaved={() => undefined} />
      )}
      {webhook && open === 'rotate' && (
        <RotateDialog webhook={webhook} onClose={close} onSecret={setSecret} />
      )}
      {webhook && open === 'test' && <TestDialog webhooks={[webhook]} onClose={close} />}
      {webhook && open === 'delete' && <DeleteDialog webhook={webhook} onClose={close} />}
      {resuming && <ResumeDialog webhook={resuming} onClose={() => setResuming(undefined)} />}
      {secret && <SecretDialog secret={secret} onClose={() => setSecret('')} />}
    </PageBody>
  );
}

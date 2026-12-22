'use client';
import { RotateCw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, date, useApi } from '../../lib/api';
import { AppliedFilter, FilterChip, FilterChips } from '../ds/filter-chip';
import { Button } from '../ds/button';
import { TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import { ConfirmDialog } from '../ds/dialog';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Filters } from '../ds/filters';
import { formatNumber } from '../ds/motion';
import { toast } from '../ds/toast';
import { readPage, writeAddress } from '../sending-list';
import { latest, readFilters } from './filters';
import { useEventTypes } from './event-picker';
import { ServerTable } from './server-table';
import { DeliveryState, type Delivery } from './webhook-delivery';
import { useHealth } from './webhook-health';
import type { Webhook } from './webhook-data';

const filters = [
  ['', 'All'],
  ['delivered', 'Delivered'],
  ['pending', 'Waiting'],
  ['failed', 'Failed'],
] as const;
const pageSize = 25;

function optionsOf(types: string[], chosen?: string) {
  const all = chosen && !types.includes(chosen) ? [chosen, ...types] : types;
  return all.map((value) => ({ value, label: value }));
}

type Replayed = { queued: number; has_more: boolean };

export function ReplayFailed({ endpoint }: { endpoint: Webhook }) {
  const [asking, setAsking] = useState(false);
  const client = useQueryClient();
  const failed = useHealth(endpoint.id).data?.failed ?? 0;
  if (!failed || endpoint.status === 'disabled') return null;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        leading={<RotateCw size={14} aria-hidden="true" />}
        onClick={() => setAsking(true)}
      >
        Send {formatNumber(failed)} failed again
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Send ${failed === 1 ? 'the failed event' : `${formatNumber(failed)} failed events`} again?`}
        description="Each keeps its event ID, so your server can skip the ones it already handled. Fix the cause first, or they fail again."
        confirmLabel="Send again"
        confirmVariant="primary"
        icon={<RotateCw size={18} />}
        onConfirm={async () => {
          const { queued, has_more } = await api<Replayed>(
            `platform/webhooks/${endpoint.id}/replay`,
            'POST',
            { status: 'failed' },
          );
          toast.success(
            `${formatNumber(queued)} ${queued === 1 ? 'event is' : 'events are'} on the way`,
            {
              description: has_more
                ? 'There are more. Send the rest once these arrived.'
                : undefined,
            },
          );
          void client.invalidateQueries({ queryKey: ['api'] });
        }}
      />
    </>
  );
}

export function Deliveries({
  endpoint,
  title,
  writable = false,
  onOpen,
}: {
  endpoint?: Webhook;
  title: string;
  writable?: boolean;
  onOpen: (id: string) => void;
}) {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const status = filters.find(([value]) => value === params.get('status'))?.[0] ?? '';
  const types = useEventTypes().data?.data ?? [];
  const event = readFilters(params, ['type']);
  const about = ['email_id', 'event_id'].filter((name) => params.get(name));
  const search = new URLSearchParams({
    limit: String(pageSize),
    page: String(page),
    ...(endpoint && { endpoint_id: endpoint.id }),
    ...(status && { status }),
    ...Object.fromEntries(
      ['type', ...about].flatMap((name) => {
        const value = params.get(name);
        return value ? [[name, value]] : [];
      }),
    ),
  });
  const change = (values: Record<string, string>) => writeAddress('', { ...values, page: '' });
  const clear = () => change({ status: '', type: '', email_id: '', event_id: '' });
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
      tour="webhooks-deliveries"
      title={title}
      action={endpoint && writable && <ReplayFailed endpoint={endpoint} />}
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
        <>
          <FilterChips label="Delivery status">
            {filters.map(([value, label]) => (
              <FilterChip
                key={value}
                selected={status === value}
                onSelectedChange={() => change({ status: value })}
              >
                {label}
              </FilterChip>
            ))}
          </FilterChips>
          {about.map((name) => (
            <AppliedFilter
              key={name}
              name={name === 'email_id' ? 'Email' : 'Event ID'}
              operator="is"
              onRemove={() => change({ [name]: '' })}
            >
              {params.get(name)!.slice(0, 8)}
            </AppliedFilter>
          ))}
          <Filters
            fields={[
              {
                id: 'type',
                label: 'Event',
                operators: [{ value: 'is', label: 'is' }],
                options: optionsOf(
                  types.map(({ type }) => type),
                  event[0]?.values[0],
                ),
              },
            ]}
            value={event}
            onValueChange={(next) => change(latest(next, ['type']))}
          />
        </>
      }
      filtered={Boolean(status || event.length || about.length)}
      onClear={clear}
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

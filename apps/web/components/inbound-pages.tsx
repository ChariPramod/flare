'use client';
import { FlaskConical, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { connectedFilter } from '../lib/connections';
import { ApiRequestButton } from './api-request';
import { ConnectedFilters } from './connected-filters';
import { StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, PageSection } from './ds/page-layout';
import { TextLink } from './ds/text-link';
import { InboundDetail } from './inbound-detail';
import { inboundLabel, inboundTones, type InboundRow } from './inbound-row';
import { SimulateDialog } from './received-actions';
import { AddRule } from './receiving-rule-form';
import { ReceivingRules } from './receiving-rules';
import {
  ListTable,
  readPage,
  ServerPages,
  useArrivals,
  writeAddress,
  type ListColumn,
} from './sending-list';
import { ProblemBanner, Quiet, ReadOnly, When } from './sending-parts';

type ReceivingDomain = { id: string; name: string; receiving: boolean };
const pageSize = 50;
const inboundId = ({ id }: { id: string }) => id;
const inboundName = (row: InboundRow) =>
  row.subject ||
  (row.status === 'parsed'
    ? '(No subject)'
    : row.status === 'failed'
      ? '(A message Flare could not read)'
      : 'Flare is reading this one');

export function InboundPage({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <InboundDetail key={id} id={id} writable={writable} />
  ) : (
    <InboundList writable={writable} />
  );
}

const inboundColumns: ListColumn<InboundRow>[] = [
  {
    id: 'subject',
    header: 'Subject',
    sortable: true,
    read: inboundName,
    cell: (row) => <TableTitle title={inboundName(row)} />,
  },
  {
    id: 'mail_from',
    header: 'From',
    width: 210,
    sortable: true,
    read: (row) => row.mail_from,
    cell: (row) => <span title={row.mail_from}>{row.mail_from || '—'}</span>,
  },
  {
    id: 'rcpt_to',
    header: 'To',
    width: 210,
    sortable: true,
    read: (row) => row.rcpt_to,
    cell: (row) => <span title={row.rcpt_to}>{row.rcpt_to}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    sortable: true,
    read: (row) => row.status,
    cell: (row) => (
      <StatusPill tone={inboundTones[row.status] ?? 'blue'}>{inboundLabel(row.status)}</StatusPill>
    ),
  },
  {
    id: 'created_at',
    header: 'Received',
    width: 160,
    sortable: true,
    firstSort: 'descending',
    read: (row) => Date.parse(row.created_at),
    cell: (row) => <When at={row.created_at} />,
  },
];

function InboundList({ writable }: { writable: boolean }) {
  const params = useSearchParams();
  const page = readPage(params.get('page') ?? '');
  const [adding, setAdding] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const domains = useApi<ReceivingDomain[]>('domains');
  const receiving = domains.data?.filter((domain) => domain.receiving) ?? [];
  return (
    <PageBody>
      <PageHeader
        title="Received email"
        description="Mail that arrived at your domains, and where it went next."
        data-tour="inbound-head"
        actions={
          writable
            ? [
                {
                  label: 'Add forwarding rule',
                  icon: <Plus size={16} aria-hidden="true" />,
                  onSelect: () => setAdding(true),
                },
                {
                  label: 'Simulate email',
                  icon: <FlaskConical size={16} aria-hidden="true" />,
                  onSelect: () => setSimulating(true),
                },
              ]
            : []
        }
      />
      {!writable && (
        <ReadOnly>
          You can read received email and its forwarding rules. Changing a rule needs the editor,
          admin or owner role.
        </ReadOnly>
      )}
      <ProblemBanner
        title="Receiving domains could not be loaded"
        error={domains.error}
        busy={domains.isFetching}
        onRetry={() => void domains.refetch()}
      />
      <ReceivedTable page={page} params={params} receiving={receiving.length > 0} />
      <Quiet>
        To answer mail with your team, make a <TextLink href="/inboxes">shared inbox</TextLink>.
        Notifications inside your product are under{' '}
        <TextLink href="/subscribers">Subscribers</TextLink>.
      </Quiet>
      <PageSection
        id="rules"
        data-tour="inbound-rules"
        title="Forwarding rules"
        description="Choose where received mail goes next: to other addresses, or to a webhook."
      >
        <ReceivingRules writable={writable} onAdd={() => setAdding(true)} />
      </PageSection>
      <AddRule
        open={adding}
        onOpenChange={setAdding}
        domains={receiving}
        loaded={domains.data !== undefined}
      />
      <SimulateDialog
        open={simulating}
        onOpenChange={setSimulating}
        domains={domains.data ?? []}
        loaded={domains.data !== undefined}
      />
    </PageBody>
  );
}

function ReceivedTable({
  page,
  params,
  receiving,
}: {
  page: number;
  params: URLSearchParams;
  receiving: boolean;
}) {
  const links = connectedFilter(params, ['domain_id', 'inbox_id']);
  const search = params.get('q') ?? '';
  const asked = { ...(search && { q: search }), ...links };
  const request = new URLSearchParams({ page: String(page), ...asked });
  const query = useApi<{ data: InboundRow[] }>(`inbound?${request}`, 5000, true);
  const rows = query.data?.data;
  const arrived = useArrivals(
    query.isPlaceholderData ? undefined : rows,
    inboundId,
    request.toString(),
  );
  const full = (rows?.length ?? 0) >= pageSize;
  const go = (next: number) => writeAddress('', { page: next > 1 ? String(next) : '' }, 'push');
  return (
    <ListTable
      label="Received email"
      noun="messages"
      query={query}
      rows={rows}
      columns={inboundColumns}
      rowId={inboundId}
      rowName={inboundName}
      rowHref={(row) => `/inbound/${row.id}`}
      arrived={arrived}
      searchLabel="Search received email…"
      searchText={inboundName}
      paged={false}
      tour="inbound-list"
      filtered={Object.keys(links).length > 0}
      onClearFilters={() => writeAddress('', { domain_id: '', inbox_id: '' })}
      filters={
        Object.keys(links).length > 0 && (
          <ConnectedFilters
            filter={links}
            onRemove={(key) => writeAddress('', { [key]: '', page: '' })}
          />
        )
      }
      actions={
        <ApiRequestButton
          title="Read this list with the API"
          call={{ path: '/v1/inbound', query: { ...asked, page } }}
        />
      }
      empty={
        page > 1 ? (
          <EmptyState
            picture={<EmptyPicture name="search" />}
            title="This page is empty"
            action={
              <Button size="sm" variant="outline" onClick={() => go(1)}>
                Go to the first page
              </Button>
            }
          >
            There are no older messages.
          </EmptyState>
        ) : (
          <EmptyState
            picture={<EmptyPicture name="campaigns" />}
            title="No received email yet"
            action={
              !receiving && (
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              )
            }
          >
            {receiving
              ? 'Send a message to an address on a receiving domain. It appears here within seconds.'
              : 'Turn on receiving for a domain and publish its MX record, then its mail arrives here.'}
          </EmptyState>
        )
      }
      footer={
        (page > 1 || full) && (
          <ServerPages
            label="Received email pages"
            previous="Previous received messages"
            next="Next received messages"
            onPrevious={page > 1 ? () => go(page - 1) : undefined}
            onNext={full && !query.error ? () => go(page + 1) : undefined}
          >
            Page {page} · Up to {pageSize} messages per page
          </ServerPages>
        )
      }
    />
  );
}

'use client';
import { Globe, Plus } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { AddDomain } from './add-domain';
import { DomainDetail } from './domain-detail';
import { DomainStatus, type Domain } from './domain-details';
import { Badge, StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { TableTitle } from './ds/data-table';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { ListTable, useArrivals, type ListColumn } from './sending-list';
import { Quiet, ReadOnly, When, words } from './sending-parts';
import styles from './sending.module.css';

const domainId = ({ id }: Domain) => id;
const healthNames = {
  healthy: ['Healthy', 'sage'],
  watch: ['Watch', 'amber'],
  act: ['Act now', 'red'],
} as const;
type Standing = {
  domain_id: string;
  status: keyof typeof healthNames;
  summary: string;
  sent: number;
  delivered: number;
  bounce_rate: number;
  complaint_rate: number;
};
const rate = (value: number) => `${value.toLocaleString('en', { maximumFractionDigits: 2 })}%`;

const columnsWith = (standings: Map<string, Standing>): ListColumn<Domain>[] => [
  {
    id: 'name',
    header: 'Domain',
    sortable: true,
    read: (domain) => domain.name,
    cell: (domain) => (
      <TableTitle
        title={domain.name}
        detail={domain.region}
        leading={<Globe size={16} aria-hidden="true" className={styles.leading} />}
      />
    ),
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 140,
    sortable: true,
    read: (domain) => domain.status,
    cell: (domain) => <DomainStatus status={domain.status} />,
  },
  {
    id: 'sent',
    header: 'Last 30 days',
    width: 130,
    sortable: true,
    firstSort: 'descending',
    read: (domain) => standings.get(domain.id)?.sent ?? 0,
    cell: ({ id }) => {
      const standing = standings.get(id);
      if (!standing?.sent) return standings.size ? 'Nothing sent' : '—';
      const share = Math.floor((standing.delivered / standing.sent) * 100);
      return (
        <TableTitle
          title={`${standing.sent.toLocaleString('en')} sent`}
          detail={`${share}% delivered`}
        />
      );
    },
  },
  {
    id: 'health',
    header: 'Health',
    width: 180,
    cell: ({ id }) => {
      const standing = standings.get(id);
      if (!standing?.sent) return '—';
      const [label, tone] = healthNames[standing.status];
      return (
        <span className={styles.statusCell} title={standing.summary}>
          <StatusPill tone={tone}>{label}</StatusPill>
          <small>
            {rate(standing.bounce_rate)} bounced · {rate(standing.complaint_rate)} spam
          </small>
        </span>
      );
    },
  },
  {
    id: 'capabilities',
    header: 'Used for',
    width: 160,
    cell: (domain) => (
      <span className={styles.tags}>
        {domain.sending && <Badge>Sending</Badge>}
        {domain.receiving && <Badge>Receiving</Badge>}
      </span>
    ),
  },
  {
    id: 'created_at',
    header: 'Added',
    width: 140,
    sortable: true,
    firstSort: 'descending',
    read: (domain) => Date.parse(domain.created_at),
    cell: (domain) => <When at={domain.created_at} />,
  },
];

export function Domains({ id, writable }: { id?: string; writable: boolean }) {
  return id ? (
    <DomainDetail key={id} id={id} writable={writable} />
  ) : (
    <DomainList writable={writable} />
  );
}

function DomainList({ writable }: { writable: boolean }) {
  const query = useApi<Domain[]>('domains', 10000);
  const health = useApi<{ domains: Standing[] }>('platform/health/deliverability?days=30', 60000);
  const standings = new Map(health.data?.domains.map((item) => [item.domain_id, item]));
  const arrived = useArrivals(query.data, domainId);
  const [adding, setAdding] = useState(false);
  return (
    <PageBody>
      <PageHeader
        title="Domains"
        description="Send from a domain your recipients recognize and trust."
        data-tour="domains-head"
        primary={
          writable
            ? {
                label: 'Add domain',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => setAdding(true),
              }
            : undefined
        }
      />
      {!writable && (
        <ReadOnly>
          You can read every domain and its DNS records here. Changes need the editor, admin or
          owner role.
        </ReadOnly>
      )}
      <ListTable
        label="Domains"
        noun="domains"
        query={query}
        rows={query.data}
        columns={columnsWith(standings)}
        lines={2}
        tour="domains-list"
        rowId={domainId}
        rowName={(domain) => domain.name}
        rowHref={(domain) => `/domains/${domain.id}`}
        arrived={arrived}
        searchLabel="Search domains…"
        searchText={(domain) => `${domain.name} ${words(domain.status)} ${domain.region}`}
        empty={
          <EmptyState
            picture={<EmptyPicture name="domains" />}
            title="No domain yet"
            action={
              writable && (
                <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                  Add your first domain
                </Button>
              )
            }
          >
            Add a domain you own and publish its DNS records, then you can send from it.
          </EmptyState>
        }
      />
      {Boolean(query.data?.length) && (
        <Quiet>
          Verify your DNS records before sending. Open and click tracking are off until you enable
          them.
        </Quiet>
      )}
      <AddDomain open={adding} onOpenChange={setAdding} />
    </PageBody>
  );
}

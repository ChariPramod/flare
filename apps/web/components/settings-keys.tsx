'use client';
import { KeyRound, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi, type Session } from '../lib/api';
import { Badge, StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { TableTitle } from './ds/data-table';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Segment, Segmented } from './ds/segmented';
import { SkeletonText } from './ds/skeleton';
import { useAddressItem } from './operations/address';
import { ListTable, writeAddress, type ListColumn } from './sending-list';
import { ReadOnly, When } from './sending-parts';
import { CreateKey, type Domain } from './settings-key-create';
import { KeyFace } from './settings-key-drawer';
import { accessName, expiryState, worksFrom, type ApiKey } from './settings-key-parts';
import styles from './settings.module.css';

export function ApiKeys({
  session,
  canManage,
  canPublish,
}: {
  session: Session;
  canManage: boolean;
  canPublish: boolean;
}) {
  const params = useSearchParams();
  const [opened, setOpened] = useState(false);
  const creating = canManage && (opened || params.get('create') === '1');
  const change = (open: boolean) => {
    setOpened(open);
    if (!open) writeAddress('', { create: '' });
  };
  return (
    <PageBody>
      <PageHeader
        title="API keys"
        description="Give your applications the access they need."
        primary={
          canManage
            ? {
                label: 'Create API key',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => change(true),
              }
            : undefined
        }
      />
      {canManage ? (
        <KeyList session={session} onCreate={() => change(true)} />
      ) : (
        <ReadOnly>
          Viewers cannot see API keys. Ask an owner or admin for the editor role if you need one.
        </ReadOnly>
      )}
      <CreateKey session={session} canPublish={canPublish} open={creating} onOpenChange={change} />
    </PageBody>
  );
}

function KeyList({ session, onCreate }: { session: Session; onCreate: () => void }) {
  const current = useApi<{ data: ApiKey[] }>('platform/api-keys');
  const every = useApi<ApiKey[]>('api-keys');
  const domains = useApi<Domain[]>('domains');
  const item = useAddressItem('key');
  const [shown, setShown] = useState('active');
  const domainName = ({ domain_id }: ApiKey) =>
    domain_id
      ? (domains.data?.find(({ id }) => id === domain_id)?.name ?? 'One domain')
      : 'All domains';
  const publishing = new Set(
    every.data?.filter(({ allow_publish }) => allow_publish).map(({ id }) => id),
  );
  const active = current.data?.data.map((key) => ({
    ...key,
    allow_publish: publishing.has(key.id),
  }));
  const revoked = every.data?.filter(({ revoked_at }) => revoked_at) ?? [];
  const rows = active && [...active, ...revoked];
  const open = rows?.find(({ id }) => id === item.id);
  const columns: ListColumn<ApiKey>[] = [
    {
      id: 'name',
      header: 'Name',
      sortable: true,
      read: ({ name }) => name,
      cell: (key) => (
        <TableTitle
          title={key.name}
          detail={<span className={styles.code}>{key.prefix}…</span>}
          leading={<KeyRound size={16} aria-hidden="true" className={styles.leading} />}
        />
      ),
    },
    {
      id: 'permission',
      header: 'Access',
      width: 220,
      cell: (key) => (
        <span className={styles.badges}>
          {accessName(key.permission)}
          {key.domain_id && <span className={styles.quiet}>{domainName(key)}</span>}
          {key.allow_publish && <Badge>Can publish</Badge>}
          {key.can_manage_keys && <Badge>Manages keys</Badge>}
        </span>
      ),
    },
    {
      id: 'last_used_at',
      header: 'Last used',
      width: 132,
      sortable: true,
      firstSort: 'descending',
      read: ({ last_used_at }) => (last_used_at ? Date.parse(last_used_at) : 0),
      cell: ({ last_used_at }) => (last_used_at ? <When at={last_used_at} /> : 'Never'),
    },
    ...(shown === 'revoked'
      ? [
          {
            id: 'revoked_at',
            header: 'Revoked',
            width: 132,
            cell: ({ revoked_at }: ApiKey) => <When at={revoked_at} />,
          },
        ]
      : [
          {
            id: 'from',
            header: 'Works from',
            width: 160,
            cell: ({ allowed_ips }: ApiKey) => worksFrom(allowed_ips),
          },
          {
            id: 'expires_at',
            header: 'Expires',
            width: 152,
            sortable: true,
            read: ({ expires_at }: ApiKey) =>
              expires_at ? Date.parse(expires_at) : Number.MAX_SAFE_INTEGER,
            cell: ({ expires_at }: ApiKey) => <Expiry at={expires_at} />,
          },
        ]),
  ];
  return (
    <>
      <ListTable
        label="API keys"
        noun="keys"
        lines={2}
        query={current}
        rows={rows}
        columns={columns}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        onRowOpen={({ id }) => item.show(id)}
        searchLabel="Search API keys…"
        searchText={(key) =>
          `${key.name} ${key.prefix} ${accessName(key.permission)} ${domainName(key)} ${key.allowed_ips?.join(' ') ?? ''}`
        }
        filters={
          revoked.length > 0 && (
            <Segmented label="Keys to show" size="sm" value={shown} onValueChange={setShown}>
              <Segment value="active" count={active?.length ?? 0}>
                Active
              </Segment>
              <Segment value="revoked" count={revoked.length}>
                Revoked
              </Segment>
            </Segmented>
          )
        }
        keep={({ revoked_at }) => Boolean(revoked_at) === (shown === 'revoked')}
        filtered
        onClearFilters={() => setShown('active')}
        empty={
          <EmptyState
            picture={<EmptyPicture name="keys" />}
            title="No API key yet"
            action={
              <Button size="sm" variant="primary" onClick={onCreate}>
                Create your first key
              </Button>
            }
          >
            An API key lets your application send email through Flare.
          </EmptyState>
        }
      />
      <Drawer open={item.open} onOpenChange={(next) => !next && item.close()}>
        <DrawerContent>
          {open ? (
            <KeyFace
              key={open.id}
              item={open}
              domain={domainName(open)}
              session={session}
              onClose={item.close}
            />
          ) : (
            <>
              <DrawerHeader title="API key" />
              <DrawerBody>
                {current.isPending || every.isPending ? (
                  <SkeletonText lines={6} />
                ) : (
                  <EmptyState size="compact" title="This key is not here">
                    It may belong to another environment.
                  </EmptyState>
                )}
              </DrawerBody>
            </>
          )}
        </DrawerContent>
      </Drawer>
    </>
  );
}

function Expiry({ at }: { at?: string | null }) {
  const state = expiryState(at, new Date());
  if (state === 'never') return 'Never';
  if (state === 'expired') return <StatusPill tone="neutral">Expired</StatusPill>;
  return state === 'soon' ? (
    <StatusPill tone="amber">
      <When at={at} />
    </StatusPill>
  ) : (
    <When at={at} />
  );
}

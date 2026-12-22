'use client';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, useApi, type Session } from '../lib/api';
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
import { TextLink } from './ds/text-link';
import { useAddressItem } from './operations/address';
import { ListTable, writeAddress, type CursorPage, type ListColumn } from './sending-list';
import { ReadOnly, When } from './sending-parts';
import { keyAdvice } from './settings-key-advice';
import { CreateKey, type Domain } from './settings-key-create';
import { KeyFace } from './settings-key-drawer';
import { accessName, endName, endsSoon, worksFrom, type ApiKey } from './settings-key-parts';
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
        data-tour="keys-head"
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

async function everyKey(signal: AbortSignal, after = ''): Promise<ApiKey[]> {
  const { data, has_more } = await api<CursorPage<ApiKey>>(
    `platform/api-keys?status=all&limit=100${after && `&after=${after}`}`,
    'GET',
    undefined,
    undefined,
    signal,
  );
  return has_more ? [...data, ...(await everyKey(signal, data.at(-1)!.id))] : data;
}

function KeyList({ session, onCreate }: { session: Session; onCreate: () => void }) {
  const query = useQuery({
    queryKey: ['api', 'platform/api-keys', 'all'],
    queryFn: ({ signal }) => everyKey(signal),
    retry: false,
  });
  const domains = useApi<Domain[]>('domains');
  const item = useAddressItem('key');
  const [shown, setShown] = useState('active');
  const domainName = ({ domain_id }: ApiKey) =>
    domain_id
      ? (domains.data?.find(({ id }) => id === domain_id)?.name ?? 'One domain')
      : 'All domains';
  const rows = query.data;
  const active = rows?.filter(({ status }) => status === 'active').length ?? 0;
  const ended = (rows?.length ?? 0) - active;
  const open = rows?.find(({ id }) => id === item.id);
  const worth = rows?.filter((key) => keyAdvice(key, new Date(), key).length > 0).length ?? 0;
  const replacement = ({ replaced_by }: ApiKey) => {
    const next = replaced_by && rows?.find(({ id }) => id === replaced_by);
    return next && <TextLink href={`/api-keys?key=${next.id}`}>{next.prefix}…</TextLink>;
  };
  const columns: ListColumn<ApiKey>[] = [
    {
      id: 'name',
      header: 'Name',
      sortable: true,
      read: ({ name }) => name,
      cell: (key) => (
        <TableTitle
          title={
            <span className={styles.badges}>
              {key.name}
              {keyAdvice(key, new Date(), key).map(({ id, label }) => (
                <Badge key={id} tone="amber">
                  {label}
                </Badge>
              ))}
            </span>
          }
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
    ...(shown === 'ended'
      ? [
          {
            id: 'revoked_at',
            header: 'Ended',
            width: 200,
            sortable: true,
            read: ({ revoked_at }: ApiKey) => Date.parse(revoked_at!),
            cell: ({ status, revoked_at }: ApiKey) => (
              <span className={styles.badges}>
                <StatusPill tone="neutral">{endName(status)}</StatusPill>
                <When at={revoked_at} />
              </span>
            ),
          },
          {
            id: 'replaced_by',
            header: 'Replaced by',
            width: 152,
            cell: (key: ApiKey) => replacement(key) || '–',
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
            cell: ({ expires_at }: ApiKey) =>
              endsSoon(expires_at, new Date()) ? (
                <StatusPill tone="amber">
                  <When at={expires_at} />
                </StatusPill>
              ) : expires_at ? (
                <When at={expires_at} />
              ) : (
                'Never'
              ),
          },
        ]),
  ];
  return (
    <>
      <ListTable
        tour="keys-list"
        label="API keys"
        noun="keys"
        lines={2}
        query={query}
        rows={rows}
        columns={columns}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        onRowOpen={({ id }) => item.show(id)}
        searchLabel="Search API keys…"
        searchText={(key) =>
          `${key.name} ${key.prefix} ${accessName(key.permission)} ${domainName(key)} ${key.allowed_ips.join(' ')}`
        }
        filters={
          (ended > 0 || worth > 0) && (
            <Segmented label="Keys to show" size="sm" value={shown} onValueChange={setShown}>
              <Segment value="active" count={active}>
                Active
              </Segment>
              {worth > 0 && (
                <Segment value="advice" count={worth}>
                  Worth a look
                </Segment>
              )}
              {ended > 0 && (
                <Segment value="ended" count={ended}>
                  Ended
                </Segment>
              )}
            </Segmented>
          )
        }
        keep={(key) =>
          shown === 'advice'
            ? keyAdvice(key, new Date(), key).length > 0
            : (key.status === 'active') === (shown === 'active')
        }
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
              replacement={replacement(open)}
              session={session}
              onClose={item.close}
            />
          ) : (
            <>
              <DrawerHeader title="API key" />
              <DrawerBody>
                {query.isPending ? (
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
